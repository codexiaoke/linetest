import { lstatSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  ChatMessageSchema,
  ProvenanceSpecSchema,
  type ChatMessage,
  type JobRecord,
  type ModificationCard,
  type ProvenanceSpec,
  type SessionSummary,
  type WorkDocument,
} from '@linetest/contracts';
import { workPath } from '../../../infra/acp-policy.js';
import { sessionCards } from '../cards/card-plans.js';
import {
  audioPackageDraftId,
  isDraftNarrationAsset,
  pendingAudioPath,
  voiceExtractDraftId,
} from '../../../infra/media/draft-audio.js';
import {
  WORK_INDEX_DDL,
  cancelPendingInteractiveItems,
  cardAudioIds,
  cardConditionsSchema,
  decodeIndexJson,
  indexClipRecords,
  migrateOrphanMessages,
  parseIndexJob,
  parseSessionMeta,
  readConversationSessionMeta,
  readConversationSummaries,
  releasePendingCardFiles,
  type CardConditions,
  type VideoVoice,
} from './work-index-schema.js';
import {
  AgentTranscriptRecordSchema,
  readAgentTranscript,
  type AgentTranscriptRecord,
} from './transcript-storage.js';

export {
  audioPackageDraftId,
  cardAudioIds,
  isDraftNarrationAsset,
  pendingAudioPath,
  voiceExtractDraftId,
  type CardConditions,
  type VideoVoice,
};

/** 一个打开的作品独占一个同步连接。清单为事实源，每次打开均可修复丢失或过期的派生索引。 */
export class WorkIndexDb {
  private readonly db: DatabaseSync;
  private jobCache: readonly JobRecord[] | undefined;
  constructor(private readonly directory: string) {
    const path = workPath(directory, '.linetest/index.sqlite');
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      const file = workPath(directory, '.linetest/index.sqlite' + suffix);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('索引文件不安全');
    }
    this.db = new DatabaseSync(path, { timeout: 5000 });
    try {
      // 会话逐条提交，WAL 让常规提交共享检查点刷盘，避免每个流式片段都等待磁盘同步。
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  hasTables() {
    return !!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' LIMIT 1").get();
  }
  /** 取得作品写锁后再建立派生表、恢复中断任务。 */
  initialize(work: WorkDocument) {
    this.db.exec(WORK_INDEX_DDL);
    // 平滑迁移旧版 messages 表，补充 conversation_id 列并建索引。
    const msgCols = this.db
      .prepare('PRAGMA table_info(messages)')
      .all()
      .map((r) => String(r.name));
    if (!msgCols.includes('conversation_id'))
      this.db.exec('ALTER TABLE messages ADD COLUMN conversation_id TEXT');
    this.db.exec('CREATE INDEX IF NOT EXISTS by_conversation ON messages(conversation_id)');
    this.syncWork(work);
    this.transaction(() => {
      for (const job of this.jobs()) {
        if (job.state.status === 'queued' || job.state.status === 'running')
          this.saveJob({ ...job, state: { status: 'failed', message: '上次运行已中断' } });
      }
      // 迁移历史无归属会话的消息到默认会话，零数据丢失。
      migrateOrphanMessages(this.db, this.sessionMeta());
      cancelPendingInteractiveItems(this.db, (message, convId) =>
        this.saveMessage(message, convId),
      );
    });
  }
  /** 同步事务内不跨 await；派生表和调用者提供的消息更新要么一起可见，要么一起回滚。 */
  transaction<T>(run: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = run();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      // 事务内允许先读到自己的写入，回滚后须从库中恢复提交前的任务顺序和状态。
      this.jobCache = undefined;
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  syncWork(work: WorkDocument, commit?: () => void) {
    this.transaction(() => {
      this.db.exec('DELETE FROM provenance; DELETE FROM assets; DELETE FROM asset_refs');
      const asset = this.db.prepare('INSERT INTO assets VALUES (?,?,?)');
      for (const record of work.assets) asset.run(record.id, record.sha256, record.location.path);
      const ref = this.db.prepare('INSERT INTO asset_refs VALUES (?,?)');
      const provenance = this.db.prepare('INSERT INTO provenance VALUES (?,?,?,?)');
      for (const { clips } of work.tracks)
        for (const clip of clips) indexClipRecords(clip, ref, provenance);
      for (const transition of work.transitions) {
        if (!transition.soundAssetId) continue;
        ref.run(transition.soundAssetId, transition.fromClipId);
        ref.run(transition.soundAssetId, transition.toClipId);
      }
      commit?.();
    });
  }
  queryProvenance({
    clipId,
    source,
  }: {
    clipId?: string | undefined;
    source?: string | undefined;
  }): { matches: { clipId: string; provenance: ProvenanceSpec }[] } {
    const clauses: string[] = [];
    const args: string[] = [];
    if (clipId !== undefined) {
      clauses.push('clip_id = ?');
      args.push(clipId);
    }
    if (source !== undefined) {
      clauses.push('(source = ? OR filename = ?)');
      args.push(source, source);
    }
    const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
    const rows = this.db
      .prepare('SELECT clip_id,entry FROM provenance' + where + ' ORDER BY rowid')
      .all(...args);
    return {
      matches: rows.map((r) => ({
        clipId: String(r.clip_id),
        provenance: ProvenanceSpecSchema.parse(decodeIndexJson(r.entry)),
      })),
    };
  }
  assetReferences(assetId: string): string[] {
    return this.db
      .prepare('SELECT DISTINCT clip_id FROM asset_refs WHERE asset_id = ?')
      .all(assetId)
      .map((r) => String(r.clip_id));
  }
  messages(conversationId?: string): ChatMessage[] {
    const rows =
      conversationId !== undefined
        ? this.db
            .prepare('SELECT entry FROM messages WHERE conversation_id = ? ORDER BY rowid')
            .all(conversationId)
        : this.db.prepare('SELECT entry FROM messages ORDER BY rowid').all();
    return rows.map((r) => ChatMessageSchema.parse(decodeIndexJson(r.entry)));
  }
  /** 跳过后续回合的引导，后台流式追加仍只读取目标对话的一条消息。 */
  lastMessage(conversationId: string, queued: readonly string[] = []): ChatMessage | undefined {
    const sql =
      'SELECT entry FROM messages WHERE conversation_id = ? AND id NOT IN (SELECT value FROM json_each(?)) ORDER BY rowid DESC LIMIT 1';
    const row = this.db.prepare(sql).get(conversationId, JSON.stringify(queued));
    return row && ChatMessageSchema.parse(decodeIndexJson(row.entry));
  }
  /** 文件归属按整个作品查找，包含未打开会话及受定稿锁阻挡的卡。 */
  pendingCards(conversationId?: string) {
    return sessionCards(this.messages(conversationId)).filter(
      (card) => card.status === 'pending' || card.status === 'blocked_by_lock',
    );
  }
  cardConditions(cardId: string) {
    const row = this.db.prepare('SELECT entry FROM card_conditions WHERE card_id=?').get(cardId);
    return row ? cardConditionsSchema.parse(decodeIndexJson(row.entry)) : undefined;
  }
  saveCardConditions(cardId: string, conditions: CardConditions) {
    this.db
      .prepare('INSERT INTO card_conditions VALUES (?,?)')
      .run(cardId, JSON.stringify(cardConditionsSchema.parse(conditions)));
  }
  clearCardConditions(cardId: string) {
    this.db.prepare('DELETE FROM card_conditions WHERE card_id=?').run(cardId);
  }
  /** 先确定审阅或会话状态，再移除没有其他待审卡持有的暂存文件。 */
  releaseCardFiles(cards: ModificationCard[], reviewedDrafts?: readonly string[]) {
    releasePendingCardFiles(
      {
        directory: this.directory,
        remainingPending: this.pendingCards(),
        stagedSnapshots: (id) => this.stagedSnapshots(id),
        clearStagedSnapshots: (id) => this.clearStagedSnapshots(id),
        clearCardConditions: (id) => this.clearCardConditions(id),
      },
      cards,
      reviewedDrafts,
    );
  }
  saveMessage(message: ChatMessage, conversationId?: string) {
    this.db
      .prepare(
        'INSERT INTO messages(id, entry, conversation_id) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET entry=excluded.entry, conversation_id=COALESCE(excluded.conversation_id, messages.conversation_id)',
      )
      .run(message.id, JSON.stringify(ChatMessageSchema.parse(message)), conversationId ?? null);
  }
  /** 聊天按 rowid 读取。只在调用方事务内按发送顺序移动本对话的引导，不删除消息或更换 ID。 */
  moveMessagesToEnd(conversationId: string, ids: readonly string[]) {
    if (!ids.length) return;
    const move = this.db.prepare(
      'UPDATE messages SET rowid = (SELECT MAX(rowid) + 1 FROM messages) WHERE conversation_id = ? AND id = ?',
    );
    for (const id of ids) move.run(conversationId, id);
  }
  clearMessages(conversationId?: string) {
    const cards = this.pendingCards(conversationId);
    // 消息和模型上下文同生共灭，避免清空后仍能恢复旧内容。
    this.transaction(() => {
      if (conversationId !== undefined) {
        this.db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(conversationId);
        this.deleteAgentTranscript(conversationId);
      } else this.db.exec('DELETE FROM messages; DELETE FROM agent_transcript');
    });
    this.releaseCardFiles(cards);
  }
  /** 仅读取目标对话的可恢复上下文。 */
  getAgentTranscript(conversationId: string) {
    return readAgentTranscript(this.db, conversationId);
  }
  /** 校验和序列化在事务外完成，版本与整批条目原子替换。 */
  saveAgentTranscript(record: AgentTranscriptRecord) {
    const { conversationId, piAiVersion, updatedAt, entries } =
      AgentTranscriptRecordSchema.parse(record);
    const json = JSON.stringify(entries);
    this.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO agent_transcript(conversation_id, pi_ai_version, updated_at, entries)
         VALUES (?,?,?,?) ON CONFLICT(conversation_id) DO UPDATE SET
         pi_ai_version=excluded.pi_ai_version, updated_at=excluded.updated_at, entries=excluded.entries`,
        )
        .run(conversationId, piAiVersion, updatedAt, json);
    });
  }
  /** 可与删除对话、清空消息共用外层事务。 */
  deleteAgentTranscript(conversationId: string) {
    this.db.prepare('DELETE FROM agent_transcript WHERE conversation_id = ?').run(conversationId);
  }
  listConversations(): SessionSummary[] {
    return readConversationSummaries(this.db);
  }
  createConversation(id: string, title: string, updatedAt: string) {
    this.db
      .prepare(
        'INSERT INTO conversations(id, title, updated_at, agent_id, acp_session_id, acp_agent_key) VALUES (?,?,?,NULL,NULL,NULL)',
      )
      .run(id, title, updatedAt);
  }
  updateConversation(
    id: string,
    patch: { title?: string; updatedAt?: string; agentId?: string | undefined },
  ) {
    this.db
      .prepare(
        'UPDATE conversations SET title = COALESCE(?, title), updated_at = COALESCE(?, updated_at), agent_id = COALESCE(?, agent_id) WHERE id = ?',
      )
      .run(patch.title ?? null, patch.updatedAt ?? null, patch.agentId ?? null, id);
  }
  deleteConversation(id: string) {
    const cards = this.pendingCards(id);
    this.transaction(() => {
      this.db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(id);
      this.deleteAgentTranscript(id);
      this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
    });
    this.releaseCardFiles(cards);
  }
  conversationSessionMeta(
    conversationId: string,
  ): { sessionId: string; agentKey: string } | undefined {
    return readConversationSessionMeta(this.db, conversationId);
  }
  saveConversationSessionMeta(
    conversationId: string,
    meta: { sessionId: string; agentKey: string; agentId?: string },
  ) {
    this.db
      .prepare(
        'UPDATE conversations SET acp_session_id = ?, acp_agent_key = ?, agent_id = COALESCE(?, agent_id) WHERE id = ?',
      )
      .run(meta.sessionId, meta.agentKey, meta.agentId ?? null, conversationId);
  }
  clearConversationSessionMeta(conversationId: string) {
    this.db
      .prepare('UPDATE conversations SET acp_session_id = NULL, acp_agent_key = NULL WHERE id = ?')
      .run(conversationId);
  }
  sessionMeta(): { sessionId: string; agentKey: string } | undefined {
    const row = this.db.prepare('SELECT entry FROM session_meta WHERE id=1').get();
    return row ? parseSessionMeta(row.entry) : undefined;
  }
  saveSessionMeta(meta: { sessionId: string; agentKey: string }) {
    this.db
      .prepare(
        'INSERT INTO session_meta(id,entry) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET entry=excluded.entry',
      )
      .run(JSON.stringify(meta));
  }
  clearSessionMeta() {
    this.db.exec('DELETE FROM session_meta');
  }
  /** 制卡时记录原件身份和字节指纹，重开后只有旧版卡允许首次补录。 */
  stagedSnapshots(cardId: string): unknown {
    const row = this.db.prepare('SELECT entry FROM staged_snapshots WHERE card_id=?').get(cardId);
    return row ? decodeIndexJson(row.entry) : undefined;
  }
  saveStagedSnapshots(cardId: string, files: unknown) {
    this.db.prepare('INSERT INTO staged_snapshots VALUES (?,?)').run(cardId, JSON.stringify(files));
  }
  clearStagedSnapshots(cardId: string) {
    this.db.prepare('DELETE FROM staged_snapshots WHERE card_id=?').run(cardId);
  }
  /** 同一宿主至多有一条跨文件审阅记录，已有未完成记录时禁止覆盖。 */
  beginReview(intent: unknown) {
    this.db.prepare('INSERT INTO review_intent(id,entry) VALUES (1,?)').run(JSON.stringify(intent));
  }
  reviewIntent(): unknown {
    const row = this.db.prepare('SELECT entry FROM review_intent WHERE id=1').get();
    return row ? decodeIndexJson(row.entry) : undefined;
  }
  clearReviewIntent() {
    this.db.exec('DELETE FROM review_intent');
  }
  /** 连接由宿主独占。更新原位替换，新增只追加，保持首次读取的 rowid 顺序。 */
  jobs(): readonly JobRecord[] {
    return (this.jobCache ??= Object.freeze(
      this.db
        .prepare('SELECT entry FROM jobs ORDER BY rowid')
        .all()
        .map((r) => parseIndexJob(decodeIndexJson(r.entry))),
    ));
  }
  saveJob(job: JobRecord) {
    const record = parseIndexJob(job);
    this.db
      .prepare('INSERT INTO jobs VALUES (?,?) ON CONFLICT(id) DO UPDATE SET entry=excluded.entry')
      .run(record.id, JSON.stringify(record));
    const cached = this.jobCache;
    if (!cached) return;
    const i = cached.findIndex((item) => item.id === record.id);
    this.jobCache = Object.freeze(i < 0 ? [...cached, record] : cached.with(i, record));
  }
  close() {
    this.db.close();
  }
}
