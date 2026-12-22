import { isUtf8 } from 'node:buffer';
import { lstatSync, rmSync } from 'node:fs';
import { basename } from 'node:path';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { z } from 'zod';
import {
  AssetRecordSchema,
  ChatMessageSchema,
  JobRecordSchema,
  SessionSummarySchema,
  TickRangeSchema,
  type ChatMessage,
  type Clip,
  type EditProposal,
  type ModificationCard,
} from '@linetest/contracts';
import { workPath } from '../../../infra/acp-policy.js';
import { pendingAudioPath } from '../../../infra/media/draft-audio.js';
import {
  discardFiles,
  frozenSceneSchema,
  removeSnapshots,
  sha256,
  stagedIdentity,
} from '../../../infra/media/scene-files.js';

export const WORK_INDEX_DDL = `
  CREATE TABLE IF NOT EXISTS provenance(clip_id TEXT NOT NULL, source TEXT, filename TEXT, entry TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS by_clip ON provenance(clip_id);
  CREATE INDEX IF NOT EXISTS by_source ON provenance(source);
  CREATE INDEX IF NOT EXISTS by_filename ON provenance(filename);
  CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL UNIQUE, location TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS asset_refs(asset_id TEXT NOT NULL, clip_id TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS by_asset ON asset_refs(asset_id);
  CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, entry TEXT NOT NULL, conversation_id TEXT);
  CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY, title TEXT NOT NULL, updated_at TEXT NOT NULL, agent_id TEXT, acp_session_id TEXT, acp_agent_key TEXT);
  CREATE TABLE IF NOT EXISTS agent_transcript(
    conversation_id TEXT PRIMARY KEY,
    pi_ai_version TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    entries TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS staged_snapshots(card_id TEXT PRIMARY KEY, entry TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS card_conditions(card_id TEXT PRIMARY KEY, entry TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS review_intent(id INTEGER PRIMARY KEY CHECK(id=1), entry TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS session_meta(id INTEGER PRIMARY KEY CHECK(id=1), entry TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, entry TEXT NOT NULL);
`;

/** 只冻结契约解析出的副本，队列仍可更新自己的状态，旧快照不随之变化。 */
export function parseIndexJob(value: unknown) {
  const job = JobRecordSchema.parse(value);
  Object.freeze(job.state);
  return Object.freeze(job);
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
  /** 旧卡只含原声，缺省视为未美化。 */
  enhanced: z.boolean().optional(),
  voice: AssetRecordSchema,
});
export type VideoVoice = z.infer<typeof videoVoiceSchema>;

// 不改表结构。旧卡缺少生成基线时仍可读取和撤回，不能补猜当时的词典与音色。
export const cardConditionsSchema = z.strictObject({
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
          emotionOverride: z.string().optional(),
          pitchOverride: z.number().optional(),
          clipOverridesHash: z.hash('sha256').optional(),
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

export function decodeIndexJson(value: unknown): unknown {
  if (typeof value !== 'string') throw new Error('索引记录损坏');
  return JSON.parse(value);
}

export function indexClipRecords(clip: Clip, refStmt: StatementSync, provStmt: StatementSync) {
  for (const { payload } of clip.takes) {
    if ((payload.kind === 'media' || payload.kind === 'narration') && payload.assetId)
      refStmt.run(payload.assetId, clip.id);
    if (payload.kind === 'media' && payload.sourceAudio?.mode === 'on')
      refStmt.run(payload.sourceAudio.assetId, clip.id);
  }
  for (const entry of clip.provenance) {
    const source = entry.source;
    const name =
      'file' in source ? source.file : source.kind === 'asset' ? source.assetId : source.origin;
    if (source.kind === 'asset') refStmt.run(source.assetId, clip.id);
    provStmt.run(clip.id, name, basename(name.replaceAll('\\', '/')), JSON.stringify(entry));
  }
}

export function migrateOrphanMessages(
  db: DatabaseSync,
  prevMeta: { sessionId: string; agentKey: string } | undefined,
) {
  const orphanRows = db
    .prepare('SELECT id, entry FROM messages WHERE conversation_id IS NULL ORDER BY rowid')
    .all();
  if (!orphanRows.length) return;
  const legacyId = 'conv-legacy';
  const firstUser = orphanRows
    .map((r) => ChatMessageSchema.parse(decodeIndexJson(r.entry)))
    .find((m) => m.role === 'user');
  const firstText =
    firstUser?.items
      .flatMap((it) => (it.kind === 'text' ? [it.text] : []))
      .join(' ')
      .trim() ?? '';
  const title = firstText ? firstText.slice(0, 28) : '历史对话';
  db.prepare(
    'INSERT OR IGNORE INTO conversations(id, title, updated_at, agent_id, acp_session_id, acp_agent_key) VALUES (?,?,?,?,?,?)',
  ).run(
    legacyId,
    title,
    new Date().toISOString(),
    null,
    prevMeta?.sessionId ?? null,
    prevMeta?.agentKey ?? null,
  );
  db.prepare('UPDATE messages SET conversation_id = ? WHERE conversation_id IS NULL').run(legacyId);
}

export function cancelPendingInteractiveItems(
  db: DatabaseSync,
  saveMessage: (message: ChatMessage, conversationId?: string) => void,
) {
  for (const row of db
    .prepare('SELECT id, entry, conversation_id FROM messages ORDER BY rowid')
    .all()) {
    const message = ChatMessageSchema.parse(decodeIndexJson(row.entry));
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
      saveMessage(
        message,
        typeof row.conversation_id === 'string' ? row.conversation_id : undefined,
      );
  }
}

function runCleanupSafely(operation: () => void) {
  try {
    operation();
  } catch (error) {
    console.error('清理待审文件失败', error);
  }
}

export interface ReleaseCardFilesContext {
  readonly directory: string;
  readonly remainingPending: readonly ModificationCard[];
  readonly stagedSnapshots: (cardId: string) => unknown;
  readonly clearStagedSnapshots: (cardId: string) => void;
  readonly clearCardConditions: (cardId: string) => void;
}

function releaseCardScenes(
  ctx: ReleaseCardFilesContext,
  card: ModificationCard,
  activeScenes: ReadonlySet<string>,
) {
  const frozen = ctx.stagedSnapshots(card.cardId);
  if (frozen !== undefined) {
    runCleanupSafely(() => {
      const files = z
        .array(frozenSceneSchema)
        .parse(frozen)
        .filter(
          (file) =>
            card.stagingScenePaths.includes(file.name) &&
            file.key === sha256(JSON.stringify([card.cardId, file.name])),
        );
      discardFiles(
        ctx.directory,
        files.filter((file) => !activeScenes.has(file.name)),
      );
      removeSnapshots(ctx.directory, files);
    });
  } else {
    for (const name of card.stagingScenePaths) {
      if (activeScenes.has(name)) continue;
      runCleanupSafely(() => {
        if (lstatSync(workPath(ctx.directory, name), { throwIfNoEntry: false }))
          discardFiles(ctx.directory, [stagedIdentity(ctx.directory, name)]);
      });
    }
  }
  ctx.clearStagedSnapshots(card.cardId);
}

/** 先确定审阅或会话状态，再移除没有其他待审卡持有的暂存文件。 */
export function releasePendingCardFiles(
  ctx: ReleaseCardFilesContext,
  cards: readonly ModificationCard[],
  reviewedDrafts?: readonly string[],
) {
  if (!cards.length) return;
  const activeAudio = new Set(ctx.remainingPending.flatMap((card) => [...cardAudioIds(card)]));
  const activeScenes = new Set(ctx.remainingPending.flatMap((card) => card.stagingScenePaths));
  const drafts = reviewedDrafts ?? cards.flatMap((card) => [...cardAudioIds(card)]);
  for (const id of drafts) {
    const path = pendingAudioPath(id);
    if (!path || activeAudio.has(id)) continue;
    const remove = () => rmSync(workPath(ctx.directory, path), { force: true });
    // 审阅日志必须等草稿实际回收后再清除。失败交给重开恢复，不吞掉文件系统错误。
    if (reviewedDrafts) remove();
    else runCleanupSafely(remove);
  }
  for (const card of cards) {
    if (card.status !== 'accepted' && card.stagingScenePaths.length)
      releaseCardScenes(ctx, card, activeScenes);
    ctx.clearCardConditions(card.cardId);
  }
}

/** 校验并解码索引中持久化的会话元信息。 */
export function parseSessionMeta(
  entry: unknown,
): { sessionId: string; agentKey: string } | undefined {
  const parsed = decodeIndexJson(entry);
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

/** 按旧版原始字节读取会话键，损坏时由宿主新建会话。 */
export function readConversationSessionMeta(db: DatabaseSync, conversationId: string) {
  // agentCacheKey 以 NUL 分隔通道、命令和参数。Node 24 读取 TEXT 会在首个 NUL 截断，
  // 需要按 BLOB 读回完整键供宿主精确匹配。
  const row = db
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

/** 对话条数只统计可展示的消息，模型上下文独立存储。 */
export function readConversationSummaries(db: DatabaseSync) {
  const rows = db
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

/** 后台摘要先筛出可能待审的消息，再由调用方按卡片类型确认，避免解析整段历史。 */
export function readMessages(db: DatabaseSync, id?: string, pendingOnly = false) {
  const scope = id === undefined ? '' : ' WHERE conversation_id = ?';
  const filter =
    pendingOnly && id !== undefined
      ? ` AND (instr(entry, '"pending"') OR instr(entry, '"blocked_by_lock"'))`
      : '';
  const query = db.prepare('SELECT entry FROM messages' + scope + filter + ' ORDER BY rowid');
  const rows = id === undefined ? query.all() : query.all(id);
  return rows.map((row) => ChatMessageSchema.parse(decodeIndexJson(row.entry)));
}

/** 包含首个回复前失败的用户消息，忽略无回合的插话和系统通知。 */
export function readLastSettledMessage(db: DatabaseSync, conversationId: string) {
  const sql = `SELECT entry FROM messages WHERE conversation_id = ?
      AND json_extract(entry, '$.turnId') IS NOT NULL
      AND json_extract(entry, '$.status') IN ('completed','failed','interrupted')
      ORDER BY rowid DESC LIMIT 1`;
  const row = db.prepare(sql).get(conversationId);
  return row && ChatMessageSchema.parse(decodeIndexJson(row.entry));
}
