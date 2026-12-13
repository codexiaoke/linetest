import { isUtf8 } from 'node:buffer';
import { DatabaseSync } from 'node:sqlite';
import { basename } from 'node:path';
import { lstatSync, rmSync } from 'node:fs';
import { z } from 'zod';
import {
  ProvenanceQuery,
  AssetRecordSchema,
  ChatMessageSchema,
  JobRecordSchema,
  ProvenanceSpecSchema,
  SessionSummarySchema,
  TickRangeSchema,
  type ChatMessage,
  type EditProposal,
  type JobRecord,
  type ModificationCard,
  type SessionSummary,
  type WorkDocument,
} from '@linetest/contracts';
import { workPath } from './acp-policy.js';
import {
  discardFiles,
  frozenSceneSchema,
  removeSnapshots,
  sha256,
  stagedIdentity,
} from './scene-files.js';

const narrationDraftId = /^tts-draft-(?:[a-f0-9-]{36}-)?[a-f0-9]{64}$/u;
const pendingNarrationId = /^tts-draft-[a-f0-9-]{36}-([a-f0-9]{64})$/u;
export const isDraftNarrationAsset = (id: string) => narrationDraftId.test(id);
export const voiceExtractDraftId = /^voice-extract-draft-[a-f0-9-]{36}-([a-f0-9]{64})$/u;
export const audioPackageDraftId = /^audio-package-draft-[a-f0-9-]{36}-([a-f0-9]{64})$/u;
/** 路径由宿主受控的录音标识派生，旧版正式素材 ID 不会指向暂存区。 */
export function pendingAudioPath(id: string) {
  if (pendingNarrationId.test(id) || voiceExtractDraftId.test(id))
    return `.linetest/pending-audio/${id}.wav`;
  if (audioPackageDraftId.test(id)) return `assets/generated/${id}.wav`;
}

export function cardAudioIds({ commands }: Pick<EditProposal, 'commands'>) {
  return new Set(
    commands.flatMap((command) => {
      const takes =
        command.type === 'add_clip'
          ? command.clip.takes
          : command.type === 'add_take'
            ? [command.take]
            : [];
      return takes.flatMap(({ payload }) => {
        if (payload.kind !== 'media' && payload.kind !== 'narration') return [];
        const ids = payload.assetId ? [payload.assetId] : [];
        if (payload.kind === 'media' && payload.sourceAudio?.mode === 'on')
          ids.push(payload.sourceAudio.assetId);
        return ids.filter(pendingAudioPath);
      });
    }),
  );
}

/** 原片和抽取结果的指纹同时固化，防止审阅期间换源后把旧声音配给新画面。 */
const videoVoiceSchema = z.strictObject({
  videoId: z.string(),
  videoSha256: z.hash('sha256'),
  voice: AssetRecordSchema,
});
export type VideoVoice = z.infer<typeof videoVoiceSchema>;

// 不改表结构。旧卡缺少生成基线时仍可读取和撤回，不能补猜当时的词典与音色。
const cardConditionsSchema = z.strictObject({
  anchors: z
    .array(z.strictObject({ clipId: z.string(), targetClipId: z.string(), cueId: z.string() }))
    .optional(),
  narration: z
    .strictObject({
      generation: z
        .strictObject({
          dictionaryHash: z.hash('sha256'),
          usesWorkDictionary: z.boolean(),
          profileId: z.string().optional(),
          voiceOverrideHash: z.hash('sha256').optional(),
          speedOverride: z.number().optional(),
          settingsHash: z.hash('sha256'),
        })
        .optional(),
      targets: z.array(
        z.strictObject({
          clipId: z.string(),
          sourceTakeId: z.string(),
          sourceTextHash: z.hash('sha256'),
          range: TickRangeSchema,
        }),
      ),
      touchedRanges: z.array(
        z.strictObject({
          clipId: z.string(),
          range: TickRangeSchema,
          trackId: z.string(),
          resolved: z.boolean(),
        }),
      ),
    })
    .nullable()
    .optional(),
  exclusiveMainClipId: z.string().optional(),
  /** 点击已换算成作品绝对刻度。审阅前目标被移动、裁短或切换候选时必须重新排布。 */
  htmlTarget: z
    .strictObject({ clipId: z.string(), range: TickRangeSchema, takeId: z.string() })
    .optional(),
  /** 固化制卡时的视频指纹和原声登记；重开作品仍可核对来源、重新检查两轨空位。 */
  videoVoices: z.array(videoVoiceSchema).optional(),
  talkingHead: videoVoiceSchema
    .extend({
      // 旧追加卡没有基线；损坏的替换卡仍可读取、撤回，由审阅入口拒绝应用。
      replacementHash: z.hash('sha256').optional().catch(undefined),
    })
    .optional(),
});
export type CardConditions = z.infer<typeof cardConditionsSchema>;

function decode(value: unknown): unknown {
  if (typeof value !== 'string') throw new Error('索引记录损坏');
  return JSON.parse(value);
}

/** 一个打开的作品独占一个同步连接。清单为事实源，每次打开均可修复丢失或过期的派生索引。 */
export class WorkIndexDb {
  private readonly db: DatabaseSync;
  constructor(private readonly directory: string) {
    const path = workPath(directory, '.linetest/index.sqlite');
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      const file = workPath(directory, '.linetest/index.sqlite' + suffix);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('索引文件不安全');
    }
    this.db = new DatabaseSync(path, { timeout: 5000 });
  }
  hasTables() {
    return !!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' LIMIT 1").get();
  }
  /** 取得作品写锁后再建立派生表、恢复中断任务。 */
  initialize(work: WorkDocument) {
    this.db.exec(`
        CREATE TABLE IF NOT EXISTS provenance(clip_id TEXT NOT NULL, source TEXT, filename TEXT, entry TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS by_clip ON provenance(clip_id);
        CREATE INDEX IF NOT EXISTS by_source ON provenance(source);
        CREATE INDEX IF NOT EXISTS by_filename ON provenance(filename);
        CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL UNIQUE, location TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS asset_refs(asset_id TEXT NOT NULL, clip_id TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS by_asset ON asset_refs(asset_id);
        CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, entry TEXT NOT NULL, conversation_id TEXT);
        CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY, title TEXT NOT NULL, updated_at TEXT NOT NULL, agent_id TEXT, acp_session_id TEXT, acp_agent_key TEXT);
        CREATE TABLE IF NOT EXISTS staged_snapshots(card_id TEXT PRIMARY KEY, entry TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS card_conditions(card_id TEXT PRIMARY KEY, entry TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS review_intent(id INTEGER PRIMARY KEY CHECK(id=1), entry TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS session_meta(id INTEGER PRIMARY KEY CHECK(id=1), entry TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, entry TEXT NOT NULL);
      `);
    // 平滑迁移旧版 messages 表，补充 conversation_id 列并建索引。
    const msgCols = this.db
      .prepare('PRAGMA table_info(messages)')
      .all()
      .map((r) => String(r.name));
    if (!msgCols.includes('conversation_id')) {
      this.db.exec('ALTER TABLE messages ADD COLUMN conversation_id TEXT');
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS by_conversation ON messages(conversation_id)');
    this.syncWork(work);
    this.transaction(() => {
      for (const job of this.jobs()) {
        if (job.state.status === 'queued' || job.state.status === 'running')
          this.saveJob({ ...job, state: { status: 'failed', message: '上次运行已中断' } });
      }
      // 迁移历史无归属会话的消息到默认会话，零数据丢失。
      const orphanRows = this.db
        .prepare('SELECT id, entry FROM messages WHERE conversation_id IS NULL ORDER BY rowid')
        .all();
      if (orphanRows.length > 0) {
        const legacyId = 'conv-legacy';
        const firstUser = orphanRows
          .map((r) => ChatMessageSchema.parse(decode(r.entry)))
          .find((m) => m.role === 'user');
        const firstText =
          firstUser?.items
            .flatMap((it) => (it.kind === 'text' ? [it.text] : []))
            .join(' ')
            .trim() ?? '';
        const title = firstText ? firstText.slice(0, 28) : '历史对话';
        const now = new Date().toISOString();
        const prevMeta = this.sessionMeta();
        this.db
          .prepare(
            'INSERT OR IGNORE INTO conversations(id, title, updated_at, agent_id, acp_session_id, acp_agent_key) VALUES (?,?,?,?,?,?)',
          )
          .run(legacyId, title, now, null, prevMeta?.sessionId ?? null, prevMeta?.agentKey ?? null);
        this.db
          .prepare('UPDATE messages SET conversation_id = ? WHERE conversation_id IS NULL')
          .run(legacyId);
      }
      for (const row of this.db
        .prepare('SELECT id, entry, conversation_id FROM messages ORDER BY rowid')
        .all()) {
        const message = ChatMessageSchema.parse(decode(row.entry));
        let changed = false;
        for (const item of message.items) {
          if (item.kind === 'permission' && item.response.status === 'pending') {
            item.response = { status: 'cancelled' };
            changed = true;
          }
          if (item.kind === 'clarification' && item.status === 'pending') {
            item.status = 'cancelled';
            changed = true;
          }
        }
        if (changed)
          this.saveMessage(
            message,
            typeof row.conversation_id === 'string' ? row.conversation_id : undefined,
          );
      }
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
        for (const clip of clips) {
          for (const { payload } of clip.takes) {
            if ((payload.kind === 'media' || payload.kind === 'narration') && payload.assetId)
              ref.run(payload.assetId, clip.id);
            if (payload.kind === 'media' && payload.sourceAudio?.mode === 'on')
              ref.run(payload.sourceAudio.assetId, clip.id);
          }
          for (const entry of clip.provenance) {
            const source = entry.source;
            const name =
              'file' in source
                ? source.file
                : source.kind === 'asset'
                  ? source.assetId
                  : source.origin;
            if (source.kind === 'asset') ref.run(source.assetId, clip.id);
            provenance.run(
              clip.id,
              name,
              basename(name.replaceAll('\\', '/')),
              JSON.stringify(entry),
            );
          }
        }
      for (const transition of work.transitions)
        if (transition.soundAssetId) {
          ref.run(transition.soundAssetId, transition.fromClipId);
          ref.run(transition.soundAssetId, transition.toClipId);
        }
      commit?.();
    });
  }
  queryProvenance({
    clipId,
    source,
  }: ReturnType<typeof ProvenanceQuery.input.parse>): ReturnType<
    typeof ProvenanceQuery.output.parse
  > {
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
        provenance: ProvenanceSpecSchema.parse(decode(r.entry)),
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
    const rows = conversationId
      ? this.db
          .prepare('SELECT entry FROM messages WHERE conversation_id = ? ORDER BY rowid')
          .all(conversationId)
      : this.db.prepare('SELECT entry FROM messages ORDER BY rowid').all();
    return rows.map((r) => ChatMessageSchema.parse(decode(r.entry)));
  }
  /** 文件归属按整个作品查找，包含未打开会话及受定稿锁阻挡的卡。 */
  pendingCards(conversationId?: string) {
    return this.messages(conversationId).flatMap(({ items }) =>
      items.flatMap((item) =>
        item.kind === 'modification' &&
        (item.card.status === 'pending' || item.card.status === 'blocked_by_lock')
          ? [item.card]
          : [],
      ),
    );
  }
  cardConditions(cardId: string) {
    const row = this.db.prepare('SELECT entry FROM card_conditions WHERE card_id=?').get(cardId);
    return row ? cardConditionsSchema.parse(decode(row.entry)) : undefined;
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
    if (!cards.length) return;
    const remaining = this.pendingCards();
    const audio = new Set(remaining.flatMap((card) => [...cardAudioIds(card)]));
    const scenes = new Set(remaining.flatMap((card) => card.stagingScenePaths));
    function cleanup(operation: () => void) {
      try {
        operation();
      } catch (error) {
        console.error('清理待审文件失败', error);
      }
    }
    const drafts = reviewedDrafts ?? cards.flatMap((card) => [...cardAudioIds(card)]);
    for (const id of drafts) {
      const path = pendingAudioPath(id);
      if (!path || audio.has(id)) continue;
      const remove = () => rmSync(workPath(this.directory, path), { force: true });
      // 审阅日志必须等草稿实际回收后再清除。失败交给重开恢复，不吞掉文件系统错误。
      if (reviewedDrafts) remove();
      else cleanup(remove);
    }
    for (const card of cards) {
      if (card.status !== 'accepted' && card.stagingScenePaths.length) {
        const frozen = this.stagedSnapshots(card.cardId);
        if (frozen !== undefined) {
          cleanup(() => {
            const files = z
              .array(frozenSceneSchema)
              .parse(frozen)
              .filter(
                (file) =>
                  card.stagingScenePaths.includes(file.name) &&
                  file.key === sha256(JSON.stringify([card.cardId, file.name])),
              );
            discardFiles(
              this.directory,
              files.filter((file) => !scenes.has(file.name)),
            );
            removeSnapshots(this.directory, files);
          });
        } else {
          for (const name of card.stagingScenePaths) {
            if (!scenes.has(name))
              cleanup(() => {
                if (lstatSync(workPath(this.directory, name), { throwIfNoEntry: false }))
                  discardFiles(this.directory, [stagedIdentity(this.directory, name)]);
              });
          }
        }
        this.clearStagedSnapshots(card.cardId);
      }
      this.clearCardConditions(card.cardId);
    }
  }
  saveMessage(message: ChatMessage, conversationId?: string) {
    this.db
      .prepare(
        'INSERT INTO messages(id, entry, conversation_id) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET entry=excluded.entry, conversation_id=COALESCE(excluded.conversation_id, messages.conversation_id)',
      )
      .run(message.id, JSON.stringify(ChatMessageSchema.parse(message)), conversationId ?? null);
  }
  clearMessages(conversationId?: string) {
    const cards = this.pendingCards(conversationId);
    if (conversationId) {
      this.db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(conversationId);
    } else {
      this.db.exec('DELETE FROM messages');
    }
    this.releaseCardFiles(cards);
  }
  listConversations(): SessionSummary[] {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.title, c.updated_at, c.agent_id, COUNT(m.id) AS msg_count
         FROM conversations c
         LEFT JOIN messages m ON m.conversation_id = c.id
         GROUP BY c.id
         ORDER BY c.updated_at DESC, c.rowid DESC`,
      )
      .all();
    return rows.map((r) =>
      SessionSummarySchema.parse({
        id: String(r.id),
        title: String(r.title),
        updatedAt: String(r.updated_at),
        messageCount: Number(r.msg_count ?? 0),
        ...(typeof r.agent_id === 'string' && r.agent_id ? { agentId: r.agent_id } : {}),
      }),
    );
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
    const row = this.db
      .prepare('SELECT title, updated_at, agent_id FROM conversations WHERE id = ?')
      .get(id);
    if (!row) return;
    this.db
      .prepare('UPDATE conversations SET title = ?, updated_at = ?, agent_id = ? WHERE id = ?')
      .run(
        patch.title ?? String(row.title),
        patch.updatedAt ?? String(row.updated_at),
        patch.agentId !== undefined
          ? patch.agentId
          : typeof row.agent_id === 'string'
            ? row.agent_id
            : null,
        id,
      );
  }
  deleteConversation(id: string) {
    const cards = this.pendingCards(id);
    this.transaction(() => {
      this.db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(id);
      this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
    });
    this.releaseCardFiles(cards);
  }
  conversationSessionMeta(
    conversationId: string,
  ): { sessionId: string; agentKey: string } | undefined {
    // agentCacheKey 以 NUL 分隔通道、命令和参数。Node 24 读取 TEXT 会在首个 NUL 截断，
    // 按原始字节读取旧库，保留完整键供宿主精确匹配，损坏或只剩通道名时回退新建会话。
    const row = this.db
      .prepare(
        'SELECT acp_session_id, CAST(acp_agent_key AS BLOB) AS acp_agent_key FROM conversations WHERE id = ?',
      )
      .get(conversationId);
    if (
      row &&
      typeof row.acp_session_id === 'string' &&
      row.acp_session_id &&
      row.acp_agent_key instanceof Uint8Array &&
      row.acp_agent_key.includes(0) &&
      isUtf8(row.acp_agent_key)
    ) {
      return {
        sessionId: row.acp_session_id,
        agentKey: Buffer.from(row.acp_agent_key).toString('utf8'),
      };
    }
    return undefined;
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
    if (!row) return undefined;
    const parsed = decode(row.entry);
    if (
      parsed &&
      typeof parsed === 'object' &&
      'sessionId' in parsed &&
      typeof parsed.sessionId === 'string' &&
      'agentKey' in parsed &&
      typeof parsed.agentKey === 'string'
    ) {
      return { sessionId: parsed.sessionId, agentKey: parsed.agentKey };
    }
    return undefined;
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
    return row ? decode(row.entry) : undefined;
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
    return row ? decode(row.entry) : undefined;
  }
  clearReviewIntent() {
    this.db.exec('DELETE FROM review_intent');
  }
  jobs(): JobRecord[] {
    return this.db
      .prepare('SELECT entry FROM jobs ORDER BY rowid')
      .all()
      .map((r) => JobRecordSchema.parse(decode(r.entry)));
  }
  saveJob(job: JobRecord) {
    this.db
      .prepare('INSERT INTO jobs VALUES (?,?) ON CONFLICT(id) DO UPDATE SET entry=excluded.entry')
      .run(job.id, JSON.stringify(JobRecordSchema.parse(job)));
  }
  close() {
    this.db.close();
  }
}
