import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { z } from 'zod';
import {
  StagingScenePathSchema,
  WorkDocumentSchema,
  WorkSnapshotEntrySchema,
  type ChatMessage,
  type ModificationCard,
  type WorkDocument,
  type WorkSnapshotEntry,
} from '@linetest/contracts';
import { workPath } from '../../../infra/acp-policy.js';
import { createFileAtomic, writeFileAtomic } from '../../../infra/atomic-fs.js';
import {
  discardFiles,
  freezeScenes,
  frozenSceneSchema,
  linkCandidates,
  readReviewedSource,
  removeSnapshots,
  settleCandidates,
  sha256,
  stagedIdentity,
  verifyScene,
} from '../../../infra/media/scene-files.js';
import { acquireWorkLock } from '../../../infra/work-lock.js';
import { checkPlanCard, sessionCards } from '../cards/card-plans.js';
import { WorkIndexDb, cardAudioIds, type CardConditions } from './work-index-db.js';
import {
  audioIdentity,
  isReviewCommitted,
  prepareWorkDirectories,
  readValidatedSnapshot,
  reviewIntentSchema,
  settleAudio,
  type ReviewAudio,
  type ReviewIntent,
  type WorkSaveOptions,
} from './work-review-audio.js';

export { audioIdentity, settleAudio, type ReviewAudio, type WorkSaveOptions };

interface WorkRepositoryInit {
  readonly directory: string;
  readonly work: WorkDocument;
  readonly index: WorkIndexDb;
  readonly lock: ReturnType<typeof acquireWorkLock>;
  readonly manifestDigest: string;
}

/** 持有作品的唯一写锁与索引连接，先取得锁再读取清单或恢复审阅。 */
export class WorkRepository {
  requiresReopen = false;
  private closed = false;
  readonly directory: string;
  public work: WorkDocument;
  readonly index: WorkIndexDb;
  private readonly lock: ReturnType<typeof acquireWorkLock>;
  private manifestDigest: string;

  private constructor(init: WorkRepositoryInit) {
    this.directory = init.directory;
    this.work = init.work;
    this.index = init.index;
    this.lock = init.lock;
    this.manifestDigest = init.manifestDigest;
  }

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
      prepareWorkDirectories(root);
      if (initial) createFileAtomic(path, bytes.toString('utf8'));
      index.initialize(work);
      const repo = new WorkRepository({
        directory: root,
        work,
        index,
        lock,
        manifestDigest: sha256(bytes),
      });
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
  /** 固化文件在短事务前准备，提案、被取代卡、条件与引导顺序一起提交，失败才回收副本。 */
  saveProposal(
    card: ModificationCard,
    message: ChatMessage,
    conversationId: string,
    options: {
      extraMessages?: readonly ChatMessage[];
      conditions?: CardConditions;
      reorder?: (() => void) | undefined;
    },
  ) {
    this.lock.assertOwned();
    const { extraMessages = [], conditions, reorder } = options;
    // 无关联写入的单条消息仍用 SQLite 隐式事务。
    if (!card.stagingScenePaths.length && !conditions && !extraMessages.length && !reorder)
      return this.index.saveMessage(message, conversationId);
    const files = card.stagingScenePaths.length
      ? freezeScenes(this.directory, card.cardId, card.stagingScenePaths)
      : undefined;
    try {
      this.index.transaction(() => {
        if (files) this.index.saveStagedSnapshots(card.cardId, files);
        if (conditions) this.index.saveCardConditions(card.cardId, conditions);
        this.index.saveMessage(message, conversationId);
        for (const extra of extraMessages) this.index.saveMessage(extra, conversationId);
        reorder?.();
      });
    } catch (error) {
      if (files) removeSnapshots(this.directory, files);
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
  private commitReviewMessages(review: ReviewIntent) {
    for (const m of review.messages) this.index.saveMessage(m);
    if (review.notice) this.index.saveMessage(review.notice.message, review.notice.conversationId);
    if (review.cardId) this.index.clearStagedSnapshots(review.cardId);
    for (const id of review.cardIds ?? []) this.index.clearStagedSnapshots(id);
  }
  private recoveryDraftIds(
    review: ReviewIntent,
    committed: boolean,
    accepted: ReadonlySet<string>,
  ) {
    if (review.audio?.drafts) return review.audio.drafts;
    if (!committed || !accepted.size) return [];
    // 旧日志在写入新消息之前，仍可从原待审卡取得转正前的音频标识。
    return this.index
      .pendingCards()
      .filter((card) => accepted.has(card.cardId))
      .flatMap((card) => [...cardAudioIds(card)]);
  }
  /** 清单原子替换为提交点；新旧字节相同时用原 inode 区分，部分正式链接仍可回滚。 */
  private recoverReview(syncIndex = false) {
    const pending = this.index.reviewIntent();
    if (!pending) {
      if (syncIndex) this.index.syncWork(this.work);
      return;
    }
    const review = reviewIntentSchema.parse(pending);
    const committed = isReviewCommitted(this.directory, this.manifestDigest, this.work, review);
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
    const drafts = this.recoveryDraftIds(review, committed, accepted);
    const finish = () => {
      if (committed) this.commitReviewMessages(review);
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
  private rollbackSave(
    files: ReturnType<WorkRepository['verifyCard']>,
    audio: ReviewAudio | undefined,
    originalError: unknown,
  ): never {
    try {
      settleCandidates(this.directory, files, false);
      if (audio) settleAudio(this.directory, audio.archives, true);
      this.index.clearReviewIntent();
    } catch (recoveryError) {
      this.requiresReopen = true;
      throw new AggregateError([originalError, recoveryError], '文件回滚未完成，请重新打开作品', {
        cause: recoveryError,
      });
    }
    throw originalError;
  }
  save(value: WorkDocument, options: WorkSaveOptions = {}) {
    const { messages = [], card, notice, audio } = options;
    const next = WorkDocumentSchema.parse(value);
    if (this.closed || this.requiresReopen) throw new Error('请重新打开作品');
    const manifest = this.checkManifest();
    const bytes = JSON.stringify(next, null, 2);
    const digest = sha256(bytes);
    // 整片共用一条审阅意图和一次清单替换。重开时，所有候选和消息按同一个提交点恢复。
    const cards: readonly ModificationCard[] = !card ? [] : Array.isArray(card) ? card : [card];
    const promotions = cards
      .filter((item) => item.status === 'accepted' && item.stagingScenePaths.length)
      .map((item) => ({ card: item, files: checkPlanCard(item, () => this.verifyCard(item)) }));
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
      if (review) this.rollbackSave(files, audio, error);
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
    return readValidatedSnapshot(this.directory, this.work.metadata.id, id);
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
