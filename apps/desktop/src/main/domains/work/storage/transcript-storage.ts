import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { IdSchema } from '@linetest/contracts';
import { decodeIndexJson } from './work-index-schema.js';

/** Pi 的图片可能出现在工具结果、嵌套消息或 source 内。拒绝载荷字段，保留引用的字节数。 */
function containsImagePayload(value: z.JSONType, inImage = false): boolean {
  if (typeof value === 'string') return /^\s*data:image\//iu.test(value);
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((item) => containsImagePayload(item, inImage));
  const image = inImage || value.type === 'image';
  return Object.entries(value).some(
    ([key, child]) =>
      (image &&
        (/^(?:data|b64_json)$|base64/iu.test(key) ||
          (key === 'bytes' && typeof child !== 'number'))) ||
      containsImagePayload(child, image),
  );
}

/** 条目内部格式由对应版本的 Pi 解释，存储层只接受可往返的 JSON，图片仅保留轻量引用。 */
export const AgentTranscriptRecordSchema = z.strictObject({
  conversationId: IdSchema,
  piAiVersion: IdSchema,
  updatedAt: z.iso.datetime({ offset: true }),
  entries: z
    .array(z.unknown().pipe(z.json()))
    .refine(
      (entries) => !containsImagePayload(entries),
      '导演会话禁止保存图片载荷，请改用图片引用',
    ),
});
/** 调用方交入未知结构的条目数组，读写两端均经相同校验。 */
export type AgentTranscriptRecord = z.input<typeof AgentTranscriptRecordSchema>;

/** 旧作品或尚未生成过的对话没有记录，不能回退到其他对话的上下文。 */
export function readAgentTranscript(
  db: DatabaseSync,
  conversationId: string,
): AgentTranscriptRecord | undefined {
  const row = db
    .prepare(
      'SELECT pi_ai_version, updated_at, entries FROM agent_transcript WHERE conversation_id = ?',
    )
    .get(conversationId);
  if (!row) return undefined;
  return AgentTranscriptRecordSchema.parse({
    conversationId,
    piAiVersion: row.pi_ai_version,
    updatedAt: row.updated_at,
    entries: decodeIndexJson(row.entries),
  });
}

/** 校验在执行前完成，返回的写入操作由宿主在短事务中执行。 */
export function prepareAgentTranscript(db: DatabaseSync, record: AgentTranscriptRecord) {
  const { conversationId, piAiVersion, updatedAt, entries } =
    AgentTranscriptRecordSchema.parse(record);
  const json = JSON.stringify(entries);

  return () =>
    db
      .prepare(
        `INSERT INTO agent_transcript(conversation_id, pi_ai_version, updated_at, entries)
         VALUES (?,?,?,?) ON CONFLICT(conversation_id) DO UPDATE SET
         pi_ai_version=excluded.pi_ai_version, updated_at=excluded.updated_at, entries=excluded.entries`,
      )
      .run(conversationId, piAiVersion, updatedAt, json);
}
