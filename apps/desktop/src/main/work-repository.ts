import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  unlinkSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import {
  StagingScenePathSchema,
  WorkDocumentSchema,
  ChatMessageSchema,
  type ChatMessage,
  type ModificationCard,
  WorkSnapshotEntrySchema,
  type WorkDocument,
  type WorkSnapshotEntry,
} from '@linetest/contracts';
import { writeFileAtomic, createFileAtomic } from './atomic-fs.js';
import {
  stagedIdentity,
  publishedName,
  linkCandidates,
  settleCandidates,
  promotionSchema,
  frozenSceneSchema,
  fileIdentitySchema,
  freezeScenes,
  verifyScene,
  readReviewedSource,
  hasPublishedScenes,
  matchesFile,
  removeSnapshots,
  sha256,
  discardFiles,
  SceneFileIdentitySchema,
} from './scene-files.js';
import { workPath } from './acp-policy.js';
import { checkPlanCard, sessionCards } from './card-plans.js';
import { acquireWorkLock } from './work-lock.js';
import { WorkIndexDb, cardAudioIds, pendingAudioPath } from './work-index-db.js';

const snapshotSchema = z.strictObject({ entry: WorkSnapshotEntrySchema, work: WorkDocumentSchema });
const directories = [
  'scenes/.staging',
  'assets/captures',
  'assets/generated',
  'snapshots',
  'exports',
];
function prepareDirectories(root: string) {
  for (const name of directories) mkdirSync(workPath(root, name), { recursive: true });
}
// 恢复日志也只能指向宿主按摘要派生的三类正式 WAV，不能把任意相对路径变成清理目标。
const archiveSchema = fileIdentitySchema
  .extend({
    name: z.string(),
    sha256: z.hash('sha256'),
    created: z.boolean(),
    size: z.int().nonnegative(),
  })
  .refine((file) =>
    [
      'assets/tts-' + file.sha256.slice(0, 12) + '.wav',
      'assets/voice-extract-' + file.sha256.slice(0, 12) + '.wav',
      'assets/generated/audio-package-' + file.sha256 + '.wav',
    ].includes(file.name),
  );
type AudioArchive = z.infer<typeof archiveSchema>;

/** 从本次预检的卡取草稿 ID。转正后命令可能已换成去重后的正式素材 ID。 */
export interface ReviewAudio {
  archives: AudioArchive[];
  drafts: string[];
}

/** 记录独占创建或复用的归档，回滚不动复用文件。 */
export function audioIdentity(
  directory: string,
  name: string,
  digest: string,
  created: boolean,
): AudioArchive {
  const stat = lstatSync(workPath(directory, name), { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n) throw new Error('音频归档必须是独立的普通文件');
  return archiveSchema.parse({
    name,
    sha256: digest,
    created,
    device: String(stat.dev),
    inode: String(stat.ino),
    size: Number(stat.size),
  });
}

// 在同一文件句柄上分块验摘要，避免为大段原声再分配整片缓冲区。
function matchesAudio(path: string, file: AudioArchive) {
  if (!matchesFile(path, file)) return false;
  const fd = openSync(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (
      !stat.isFile() ||
      String(stat.dev) !== file.device ||
      String(stat.ino) !== file.inode ||
      stat.nlink !== 1n ||
      Number(stat.size) !== file.size
    )
      return false;
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(Math.min(file.size, 1024 * 1024));
    for (let offset = 0; offset < file.size;) {
      const count = readSync(fd, buffer, 0, Math.min(file.size - offset, buffer.length), null);
      if (!count) return false;
      hash.update(buffer.subarray(0, count));
      offset += count;
    }
    return (
      hash.digest('hex') === file.sha256 &&
      fstatSync(fd).size === file.size &&
      matchesFile(path, file)
    );
  } finally {
    closeSync(fd);
  }
}

/** 提交前复核全部归档。清单尚未提交时只回收本批创建、物理身份和内容仍一致的文件。 */
export function settleAudio(
  directory: string,
  archives: readonly AudioArchive[],
  rollback: boolean,
) {
  for (const file of archives) {
    if (rollback && !file.created) continue;
    const path = join(workPath(directory, dirname(file.name)), basename(file.name));
    const matches = matchesAudio(path, file);
    if (rollback) {
      if (matches) unlinkSync(path);
    } else if (!matches) throw new Error('音频归档已被替换或内容已变化，请检查文件后重新审阅');
  }
}

const reviewIntentSchema = z.strictObject({
  audio: z
    .strictObject({
      archives: z.array(archiveSchema),
      drafts: z.array(z.string().refine((id) => !!pendingAudioPath(id))),
    })
    .optional(),
  digest: z.hash('sha256'),
  previousDigest: z.hash('sha256').optional(),
  previousManifest: fileIdentitySchema.optional(),
  cardId: z.string().optional(),
  cardIds: z.array(z.string()).optional(),
  messages: z.array(ChatMessageSchema),
  // 新增的撤销记录需要会话归属。旧消息沿用数据库中原有的会话。
  notice: z.strictObject({ message: ChatMessageSchema, conversationId: z.string() }).optional(),
  promote: z.array(promotionSchema),
  discard: z.array(z.union([frozenSceneSchema, SceneFileIdentitySchema])),
});
/** 持有作品的唯一写锁与索引连接，先取得锁再读取清单或恢复审阅。 */
export class WorkRepository {
  requiresReopen = false;
  private closed = false;
  private constructor(
    readonly directory: string,
    public work: WorkDocument,
    readonly index: WorkIndexDb,
    private readonly lock: ReturnType<typeof acquireWorkLock>,
    private manifestDigest: string,
  ) {}
  static create(directory: string, value: WorkDocument) {
    const work = WorkDocumentSchema.parse(value);
    mkdirSync(directory, { recursive: true });
    const root = realpathSync.native(directory);
    if (existsSync(workPath(root, 'linetest.json')))
      throw new Error('目录已有作品，请使用打开作品');
    return this.load(root, work);
  }
  static open(directory: string) {
    const root = realpathSync.native(directory);
    if (!existsSync(workPath(root, 'linetest.json'))) throw new Error('目录缺少作品清单');
    return this.load(root);
  }
  private static load(root: string, initial?: WorkDocument) {
    mkdirSync(workPath(root, '.linetest'), { recursive: true });
    const index = new WorkIndexDb(root);
    let acquired: ReturnType<typeof acquireWorkLock> | undefined;
    try {
      const lock = index.transaction(() => {
        acquired = acquireWorkLock(root);
        return acquired;
      });
      const path = workPath(root, 'linetest.json');
      // 创建在写清单前中断可能只留下空索引；取得写锁后可重试，有作品数据的目录仍拒绝覆盖。
      if (initial && (existsSync(path) || index.hasTables()))
        throw new Error('目录已有作品，请使用打开作品');
      const bytes = initial ? Buffer.from(JSON.stringify(initial, null, 2)) : readFileSync(path);
      const work = initial ?? WorkDocumentSchema.parse(JSON.parse(bytes.toString('utf8')));
      prepareDirectories(root);
      if (initial) createFileAtomic(path, bytes.toString('utf8'));
      index.initialize(work);
      const repo = new WorkRepository(root, work, index, lock, sha256(bytes));
      repo.recoverReview();
      return repo;
    } catch (error) {
      try {
        acquired?.release();
      } finally {
        index.close();
      }
      throw error;
    }
  }
  /** 固化副本在制卡成功前写好，卡、对应指纹及可选被取代卡更新在同一个 SQLite 事务内出现。 */
  saveProposal(
    card: ModificationCard,
    message: ChatMessage,
    conversationId?: string,
    extraMessages: readonly ChatMessage[] = [],
  ) {
    this.lock.assertOwned();
    if (!card.stagingScenePaths.length) {
      this.index.saveMessage(message, conversationId);
      for (const extra of extraMessages) this.index.saveMessage(extra, conversationId);
      return;
    }
    const files = freezeScenes(this.directory, card.cardId, card.stagingScenePaths);
    try {
      this.index.transaction(() => {
        this.index.saveStagedSnapshots(card.cardId, files);
        this.index.saveMessage(message, conversationId);
        for (const extra of extraMessages) this.index.saveMessage(extra, conversationId);
      });
    } catch (error) {
      removeSnapshots(this.directory, files);
      throw error;
    }
  }
  private recordedScenes(card: ModificationCard) {
    const stored = this.index.stagedSnapshots(card.cardId);
    if (stored === undefined) return;
    const files = z.array(frozenSceneSchema).parse(stored);
    if (
      files.length !== card.stagingScenePaths.length ||
      files.some(
        (file, i) =>
          file.name !== card.stagingScenePaths[i] ||
          file.key !== sha256(JSON.stringify([card.cardId, file.name])),
      )
    )
      throw new Error('修改卡与固化候选不匹配');
    return files;
  }
  /** 旧版待审卡首次校验时建立基准；此后重开、试看、接受均核对同一摘要。 */
  verifyCard(card: ModificationCard) {
    if (!card.stagingScenePaths.length) return [];
    this.lock.assertOwned();
    let files = this.recordedScenes(card);
    if (!files) {
      files = freezeScenes(this.directory, card.cardId, card.stagingScenePaths);
      try {
        this.index.saveStagedSnapshots(card.cardId, files);
      } catch (error) {
        removeSnapshots(this.directory, files);
        throw error;
      }
    }
    return files.map((file) => verifyScene(this.directory, file));
  }
  private discardedScenes(card: ModificationCard) {
    return (
      this.recordedScenes(card) ??
      card.stagingScenePaths
        .filter((name) => existsSync(workPath(this.directory, StagingScenePathSchema.parse(name))))
        .map((name) => stagedIdentity(this.directory, name))
    );
  }
  /** 清单原子替换为提交点；新旧字节相同时用原 inode 区分，部分正式链接仍可回滚。 */
  private recoverReview(syncIndex = false) {
    const pending = this.index.reviewIntent();
    if (!pending) {
      if (syncIndex) this.index.syncWork(this.work);
      return;
    }
    const review = reviewIntentSchema.parse(pending);
    let committed: boolean;
    if (review.previousDigest && review.previousManifest) {
      if (this.manifestDigest !== review.previousDigest && this.manifestDigest !== review.digest)
        throw new Error('审阅恢复时发现作品清单已被外部更改');
      committed =
        this.manifestDigest === review.digest &&
        (review.digest !== review.previousDigest ||
          !matchesFile(workPath(this.directory, 'linetest.json'), review.previousManifest));
    } else {
      // 旧日志只记录规范 JSON 摘要和链接身份，必须同时核对这两项证据。
      committed = review.digest === sha256(JSON.stringify(this.work));
      if (committed && !hasPublishedScenes(this.directory, review.promote)) {
        // 若清单已引用待转正目标，缺失正式文件是损坏；不可按未提交静默清除日志。
        const names = new Set(review.promote.map((file) => publishedName(file.name)));
        committed = this.work.tracks.some((track) =>
          track.clips.some((clip) =>
            clip.takes.some(
              ({ payload }) => payload.kind === 'custom_scene' && names.has(payload.path),
            ),
          ),
        );
      }
    }
    if (!committed && review.audio) settleAudio(this.directory, review.audio.archives, true);
    settleCandidates(this.directory, review.promote, committed);
    if (committed) {
      discardFiles(this.directory, review.discard);
      removeSnapshots(this.directory, [...review.promote, ...review.discard]);
    }
    const accepted = new Set(review.cardIds ?? (review.cardId ? [review.cardId] : []));
    const released = sessionCards(review.messages).filter(
      (c) => accepted.has(c.cardId) && c.status === 'accepted',
    );
    // 旧日志在写入新消息之前，仍可从原待审卡取得转正前的音频标识。
    const drafts =
      review.audio?.drafts ??
      (committed && accepted.size
        ? this.index
            .pendingCards()
            .filter((card) => accepted.has(card.cardId))
            .flatMap((card) => [...cardAudioIds(card)])
        : []);
    const finish = () => {
      if (committed) {
        for (const m of review.messages) this.index.saveMessage(m);
        if (review.notice)
          this.index.saveMessage(review.notice.message, review.notice.conversationId);
        if (review.cardId) this.index.clearStagedSnapshots(review.cardId);
        for (const id of review.cardIds ?? []) this.index.clearStagedSnapshots(id);
      }
    };
    if (syncIndex) this.index.syncWork(this.work, finish);
    else this.index.transaction(finish);
    // 索引同步后即使中断，重开仍能凭原草稿 ID 重试。最后清日志，所有步骤均可重复执行。
    if (committed && released.length) this.index.releaseCardFiles(released, drafts);
    this.index.clearReviewIntent();
  }
  private checkManifest() {
    this.lock.assertOwned();
    const path = workPath(this.directory, 'linetest.json');
    if (
      !lstatSync(path, { throwIfNoEntry: false })?.isFile() ||
      sha256(readFileSync(path)) !== this.manifestDigest
    ) {
      this.requiresReopen = true;
      throw new Error('作品清单已被外部修改，已停止保存，请重新打开作品');
    }
    return path;
  }
  save(
    value: WorkDocument,
    messages: ChatMessage[] = [],
    card?: ModificationCard | readonly ModificationCard[],
    notice?: z.infer<typeof reviewIntentSchema>['notice'],
    audio?: ReviewAudio,
  ) {
    const next = WorkDocumentSchema.parse(value);
    if (this.closed || this.requiresReopen) throw new Error('请重新打开作品');
    const manifest = this.checkManifest();
    const bytes = JSON.stringify(next, null, 2);
    const digest = sha256(bytes);
    // 整片共用一条审阅意图和一次清单替换。重开时，所有候选和消息按同一个提交点恢复。
    const cards: readonly ModificationCard[] = !card ? [] : Array.isArray(card) ? card : [card];
    const promotions = cards
      .filter((item) => item.status === 'accepted' && item.stagingScenePaths.length)
      .map((item) => ({
        card: item,
        files: checkPlanCard(item, () => this.verifyCard(item)),
      }));
    const files = promotions.flatMap((item) => item.files);
    const review = messages.length > 0 || !!card || !!notice;
    if (review) {
      const stat = lstatSync(manifest, { bigint: true });
      this.index.beginReview({
        audio,
        previousDigest: this.manifestDigest,
        previousManifest: { device: String(stat.dev), inode: String(stat.ino) },
        digest,
        cardIds: cards.map((item) => item.cardId),
        messages,
        notice,
        promote: files,
        discard: cards.flatMap((item) =>
          item.status === 'rejected' ? this.discardedScenes(item) : [],
        ),
      });
    }
    try {
      for (const item of promotions)
        checkPlanCard(item.card, () => linkCandidates(this.directory, item.files));
      // 临时文件刷新后、原子替换前再次核对磁盘原始字节，发现外部编辑则撤销正式链接。
      writeFileAtomic(manifest, bytes, {
        beforeRename: () => {
          for (const item of promotions)
            checkPlanCard(item.card, () => {
              for (const file of item.files) readReviewedSource(this.directory, file);
            });
          if (audio) settleAudio(this.directory, audio.archives, false);
          this.checkManifest();
        },
      });
    } catch (error) {
      if (review) {
        try {
          settleCandidates(this.directory, files, false);
          if (audio) settleAudio(this.directory, audio.archives, true);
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
    this.manifestDigest = digest;
    try {
      this.recoverReview(true);
    } catch (error) {
      this.requiresReopen = true;
      throw new Error('作品已保存，请重新打开以恢复本地索引', { cause: error });
    }
  }
  saveSnapshot(label: string): WorkSnapshotEntry {
    this.lock.assertOwned();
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
    if (this.closed) return;
    this.closed = true;
    try {
      this.index.close();
    } finally {
      this.lock.release();
    }
  }
}
