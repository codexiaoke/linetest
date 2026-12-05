import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { z } from 'zod';
import {
  StagingScenePathSchema,
  WorkDocumentSchema,
  ChatMessageSchema,
  type ChatMessage,
  WorkSnapshotEntrySchema,
  type WorkDocument,
  type WorkSnapshotEntry,
} from '@linetest/contracts';
import { writeFileAtomic, createFileAtomic } from './atomic-fs.js';
import {
  stagedIdentity,
  linkCandidates,
  settleCandidates,
  publishedName,
  discardFiles,
  SceneFileIdentitySchema,
} from './scene-files.js';
import { workPath } from './acp-policy.js';
import { WorkIndexDb } from './work-index-db.js';

const snapshotSchema = z.strictObject({ entry: WorkSnapshotEntrySchema, work: WorkDocumentSchema });
const directories = [
  'scenes/.staging',
  'assets/captures',
  'assets/generated',
  'snapshots',
  'exports',
  '.linetest',
];
function prepareDirectories(root: string) {
  for (const name of directories) mkdirSync(workPath(root, name), { recursive: true });
}
/** 同卷独占链接使每个目标原子出现；失败时只撤销本批创建的正式名字。 */
export function promoteStagedScenes(workDir: string, names: readonly string[]) {
  const files = names.map((name) => stagedIdentity(workDir, name));
  try {
    linkCandidates(workDir, files);
  } catch (error) {
    settleCandidates(workDir, files, false);
    throw error;
  }
  settleCandidates(workDir, files, true);
  return new Map(files.map((file) => [file.name, publishedName(file.name)]));
}
/** 清理时允许已不存在的暂存项；先校验整批身份，防止操作一半才发现路径越界。 */
export function discardStagedScenes(workDir: string, names: readonly string[]) {
  discardFiles(workDir, existingCandidates(workDir, names));
}
function existingCandidates(directory: string, names: readonly string[]) {
  return names
    .filter((name) => existsSync(workPath(directory, StagingScenePathSchema.parse(name))))
    .map((name) => stagedIdentity(directory, name));
}
const reviewIntentSchema = z.strictObject({
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  messages: z.array(ChatMessageSchema),
  promote: z.array(SceneFileIdentitySchema),
  discard: z.array(SceneFileIdentitySchema),
});
function digest(work: WorkDocument) {
  return createHash('sha256').update(JSON.stringify(work)).digest('hex');
}
/** 持有打开作品的磁盘入口及唯一索引，close 由工作台切换作品或退出时调用。 */
export class WorkRepository {
  readonly index: WorkIndexDb;
  requiresReopen = false;
  private constructor(
    readonly directory: string,
    public work: WorkDocument,
  ) {
    this.index = new WorkIndexDb(directory, work);
    try {
      this.recoverReview();
    } catch (error) {
      this.index.close();
      throw error;
    }
  }
  static create(directory: string, value: WorkDocument) {
    const work = WorkDocumentSchema.parse(value);
    mkdirSync(directory, { recursive: true });
    const root = realpathSync.native(directory);
    if (
      existsSync(workPath(root, 'linetest.json')) ||
      existsSync(workPath(root, '.linetest/index.sqlite'))
    )
      throw new Error('目录已有作品，请使用打开作品');
    prepareDirectories(root);
    createFileAtomic(workPath(root, 'linetest.json'), JSON.stringify(work, null, 2));
    return new WorkRepository(root, work);
  }
  static open(directory: string) {
    const root = realpathSync.native(directory);
    const work = WorkDocumentSchema.parse(
      JSON.parse(readFileSync(workPath(root, 'linetest.json'), 'utf8')),
    );
    prepareDirectories(root);
    return new WorkRepository(root, work);
  }
  /** 清单决定恢复方向：落盘前中断撤销链接，落盘后中断补齐卡状态与暂存清理。 */
  private recoverReview(syncIndex = false) {
    const pending = this.index.reviewIntent();
    if (!pending) {
      if (syncIndex) this.index.syncWork(this.work);
      return;
    }
    const review = reviewIntentSchema.parse(pending);
    const committed = review.digest === digest(this.work);
    settleCandidates(this.directory, review.promote, committed);
    if (committed) discardFiles(this.directory, review.discard);
    const finish = () => {
      if (committed) for (const m of review.messages) this.index.saveMessage(m);
      this.index.clearReviewIntent();
    };
    if (syncIndex) this.index.syncWork(this.work, finish);
    else this.index.transaction(finish);
  }
  save(
    value: WorkDocument,
    messages: ChatMessage[] = [],
    promote: readonly string[] = [],
    discard: readonly string[] = [],
  ) {
    const next = WorkDocumentSchema.parse(value),
      manifest = workPath(this.directory, 'linetest.json');
    if (this.requiresReopen) throw new Error('请重新打开作品完成索引恢复');
    const files = promote.map((name) => stagedIdentity(this.directory, name));
    const review = messages.length || files.length || discard.length;
    if (review)
      this.index.beginReview({
        digest: digest(next),
        messages,
        promote: files,
        discard: existingCandidates(this.directory, discard),
      });

    try {
      linkCandidates(this.directory, files);
      // 文件刷新在事务外完成，SQLite 只同步派生表与已确认的卡状态。
      writeFileAtomic(manifest, JSON.stringify(next, null, 2));
    } catch (error) {
      if (review) {
        try {
          settleCandidates(this.directory, files, false);
          this.index.clearReviewIntent();
        } catch (recoveryError) {
          this.requiresReopen = true;
          throw new AggregateError([error, recoveryError], '文件回滚未完成，请重新打开作品', {
            cause: recoveryError,
          });
        }
      }
      throw error;
    }
    this.work = next;
    try {
      this.recoverReview(true);
    } catch (error) {
      this.requiresReopen = true;
      throw new Error('作品已保存，请重新打开以恢复本地索引', { cause: error });
    }
  }
  saveSnapshot(label: string): WorkSnapshotEntry {
    const entry = WorkSnapshotEntrySchema.parse({
      id: randomUUID(),
      label,
      createdAt: new Date().toISOString(),
    });
    writeFileAtomic(
      workPath(this.directory, 'snapshots/' + entry.id + '.json'),
      JSON.stringify({ entry, work: this.work }, null, 2),
    );
    return entry;
  }
  private snapshot(id: string) {
    if (
      !id ||
      id.startsWith('.') ||
      /[<>:"|?*\\/]/.test(id) ||
      Array.from(id).some((c) => c.charCodeAt(0) < 32)
    )
      throw new Error('快照标识无效');
    const value = snapshotSchema.parse(
      JSON.parse(readFileSync(workPath(this.directory, 'snapshots/' + id + '.json'), 'utf8')),
    );
    if (value.entry.id !== id || value.work.metadata.id !== this.work.metadata.id)
      throw new Error('历史版本与作品不匹配');
    return value;
  }
  listSnapshots() {
    return readdirSync(workPath(this.directory, 'snapshots'))
      .filter((name) => name.endsWith('.json'))
      .map((name) => this.snapshot(name.slice(0, -5)).entry)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  readSnapshot(id: string) {
    return this.snapshot(id).work;
  }
  close() {
    this.index.close();
  }
}
