import type { Tool } from '@modelcontextprotocol/server';
import {
  AutoEditBranches,
  TICKS_PER_SECOND,
  VideoToolSchemas,
  type VideoToolInput,
  type VideoToolName,
} from '@linetest/contracts';
import { z } from 'zod';
import { richDirectorParameters } from './rich-schema.js';

const musicSegment = AutoEditBranches.audio_package.input.shape.bgmSegments.unwrap().element;
const musicSegmentsInput = z.looseObject({
  kind: z.literal('audio_package'),
  bgmSegments: z.array(musicSegment).min(2).max(16),
});

/** 仅缩短前段的尾部（≤ 0.2s 接缝微重叠）。包含、同起点、大幅交叠和无效区间仍交给正式契约拒绝。 */
export function alignMusicOverlap(args: unknown): { args: unknown; note: string } | undefined {
  const parsed = musicSegmentsInput.safeParse(args);
  if (!parsed.success) return undefined;
  const sorted = parsed.data.bgmSegments.toSorted((a, b) => a.startTick - b.startTick);
  const adjustments: string[] = [];
  for (const [i, part] of sorted.entries()) {
    const previous = sorted[i - 1];
    if (!previous || previous.endTick <= part.startTick) continue;
    if (
      previous.startTick === part.startTick ||
      previous.endTick >= part.endTick ||
      previous.endTick - part.startTick > TICKS_PER_SECOND / 5
    ) {
      return undefined;
    }
    adjustments.push(`${previous.endTick} → ${part.startTick}`);
    previous.endTick = part.startTick;
  }
  if (!adjustments.length) return undefined;
  return { args: parsed.data, note: '已对齐底乐接缝，前段 endTick ' + adjustments.join('、') };
}

/**
 * 与内置导演共用完整嵌套 JSON Schema：保留子对象字段名、必填项、枚举值（含 sfxId 17 项等）及分支说明，
 * 避免外部 ACP 客户端因浅层裁剪盲猜字段而反复触发参数校验失败。
 */
export function mcpInputSchemaFor(name: VideoToolName): Tool['inputSchema'] {
  return richDirectorParameters(VideoToolSchemas[name].input) as Tool['inputSchema'];
}

function hasUnrecognizedKey(issue: z.ZodIssue, key: string): boolean {
  return (
    issue.code === 'unrecognized_keys' &&
    'keys' in issue &&
    Array.isArray(issue.keys) &&
    issue.keys.includes(key)
  );
}

function formatSchemaIssue(name: VideoToolName, issue: z.ZodIssue): string {
  const path = issue.path.join('.');
  if (issue.code === 'invalid_union' && 'options' in issue && Array.isArray(issue.options)) {
    return path + ' 请从以下值中选择：' + issue.options.join('、');
  }
  if (name === 'preview' && hasUnrecognizedKey(issue, 'clipId')) {
    return (
      issue.message +
      '（frames 模式只按全局 frameIndices 抽帧，不接受 clipId；按片段查看请改用 mode: "storyboard"）'
    );
  }
  if (
    name === 'propose_timeline_edit' &&
    (path.endsWith('payload.path') || hasUnrecognizedKey(issue, 'scenePath'))
  ) {
    return (
      (path ? path + '：' : '') +
      issue.message +
      '（新建自定义画面请直接调用 propose_custom_scene 传 trackId/startTick/durationTicks，不要先用 propose_timeline_edit 建空 custom_scene 占位片段）'
    );
  }
  return path ? path + '：' + issue.message : issue.message;
}

/** 提供字段位置及中文纠错说明；错分支和未识别字段同样经此入口返回。 */
export function formatToolInputError(name: VideoToolName, error: z.ZodError): string {
  const details = error.issues
    .slice(0, 6)
    .map((issue) => formatSchemaIssue(name, issue))
    .join('；');
  return '工具 ' + name + ' 参数校验失败：' + details;
}

function isEmptyRecord(value: unknown): boolean {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value as Record<string, unknown>).length === 0
  );
}

function cleanNarrationSynthesisInput(input: unknown): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const record = input as Record<string, unknown>;
  if (record.mode !== 'synthesize') return input;
  const cleaned = { ...record };
  for (const key of ['text', 'takeLabel', 'voice', 'emotion'] as const) {
    if (typeof cleaned[key] === 'string' && cleaned[key].trim() === '') delete cleaned[key];
  }
  for (const mapKey of ['textsByClip', 'emotionsByClip', 'speedsByClip'] as const) {
    if (isEmptyRecord(cleaned[mapKey])) delete cleaned[mapKey];
  }
  return cleaned;
}

function cleanAutoEditInput(input: unknown): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const record = input as Record<string, unknown>;
  if (record.kind !== 'audio_package') return input;
  let next: unknown = record;
  const dropAudio =
    typeof record.audioTrackId === 'string' &&
    (record.audioTrackId.trim() === '' || record.audioTrackId === 'audio');
  const dropVoice =
    typeof record.voiceTrackId === 'string' &&
    (record.voiceTrackId.trim() === '' || record.voiceTrackId === 'voice');
  if (dropAudio || dropVoice) {
    const cleaned = { ...record };
    if (dropAudio) delete cleaned.audioTrackId;
    if (dropVoice) delete cleaned.voiceTrackId;
    next = cleaned;
  }
  return alignMusicOverlap(next)?.args ?? next;
}

/** 清理无害空占位与默认轨道提示并对齐底乐 ≤ 0.2s 微接缝，内置导演与外部 ACP 桥共享同一容错边界。 */
function normalizeVideoToolInput(name: VideoToolName, input: unknown): unknown {
  if (name === 'propose_auto_edit') return cleanAutoEditInput(input);
  if (name === 'propose_narration') return cleanNarrationSynthesisInput(input);
  return input;
}

/** 桥接端和宿主分别校验完整输入契约，并给出相同的中文纠错说明。 */
export function parseVideoToolInput<Name extends VideoToolName>(name: Name, input: unknown) {
  const checked = VideoToolSchemas[name].input.safeParse(normalizeVideoToolInput(name, input), {
    error: z.locales.zhCN().localeError,
  });
  if (!checked.success) throw new Error(formatToolInputError(name, checked.error));
  return checked.data as VideoToolInput<Name>;
}

function isSerializedByteMap(record: Record<string, unknown>): number | undefined {
  const keys = Object.keys(record);
  if (keys.length < 64) return undefined;
  // 采样校验前 16 个与末尾键，识别 JSON.stringify(Uint8Array) 产生的 {"0":137,"1":80,...} 巨型字节表。
  const sampleCount = Math.min(16, keys.length);
  for (let i = 0; i < sampleCount; i++) {
    const val = record[String(i)];
    if (typeof val !== 'number' || !Number.isInteger(val) || val < 0 || val > 255) return undefined;
  }
  const lastVal = record[String(keys.length - 1)];
  if (typeof lastVal !== 'number' || !Number.isInteger(lastVal) || lastVal < 0 || lastVal > 255) {
    return undefined;
  }
  return keys.length;
}

function isBase64Blob(value: string): boolean {
  return (
    value.length > 4096 &&
    (/^(?:data:[^;]+;base64,)?[A-Za-z0-9+/=\s]+$/.test(value.slice(0, 256)) ||
      value.startsWith('data:image/'))
  );
}

function isByteArray(value: unknown[]): boolean {
  return (
    value.length >= 64 &&
    value
      .slice(0, 16)
      .every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 255)
  );
}

function sanitizeRecordOutput(record: Record<string, unknown>, depth: number): unknown {
  if (record.type === 'Buffer' && Array.isArray(record.data)) {
    return `[binary omitted: ${record.data.length} bytes]`;
  }
  const byteMapLength = isSerializedByteMap(record);
  if (byteMapLength !== undefined) return `[binary omitted: ${byteMapLength} bytes]`;
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    cleaned[k] = sanitizeExtraToolOutput(v, depth + 1);
  }
  return cleaned;
}

/** 清理第三方插件工具返回中的原始二进制字节或超长 Base64 载荷，防止撑爆模型上下文。 */
export function sanitizeExtraToolOutput(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return isBase64Blob(value) ? `[base64 omitted: ${value.length} chars]` : value;
  }
  if (value instanceof Uint8Array || ArrayBuffer.isView(value)) {
    return `[binary omitted: ${value.byteLength} bytes]`;
  }
  if (Array.isArray(value)) {
    return isByteArray(value)
      ? `[binary omitted: ${value.length} bytes]`
      : value.map((item) => sanitizeExtraToolOutput(item, depth + 1));
  }
  if (typeof value === 'object') {
    return sanitizeRecordOutput(value as Record<string, unknown>, depth);
  }
  return value;
}

/** 安全地从 JSON Schema 恢复插件工具输入 Schema，异常时降级为通用对象而不阻塞会话启动。 */
export function restoreExtraToolInputSchema(inputJsonSchema: unknown): z.ZodType {
  if (inputJsonSchema && typeof inputJsonSchema === 'object' && !Array.isArray(inputJsonSchema)) {
    try {
      return z.fromJSONSchema(inputJsonSchema as Parameters<typeof z.fromJSONSchema>[0]);
    } catch {
      // 第三方插件 Schema 含非标准关键字时平滑降级。
    }
  }
  return z.record(z.string(), z.unknown());
}
