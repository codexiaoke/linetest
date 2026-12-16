import type { Tool } from '@modelcontextprotocol/server';
import { VideoToolSchemas, type VideoToolInput, type VideoToolName } from '@linetest/contracts';
import { z } from 'zod';

type JsonSchema = z.core.JSONSchema.BaseSchema;

function resolveSchemaProperty(root: JsonSchema, value: JsonSchema): JsonSchema | undefined {
  if (!value.$ref) return value;
  const resolved = root.$defs?.[value.$ref.split('/').at(-1) ?? ''] ?? value;
  return typeof resolved === 'object' ? resolved : undefined;
}

function buildShallowProperty(property: JsonSchema): JsonSchema {
  if (property.type === 'array') {
    const item = Array.isArray(property.items) ? undefined : property.items;
    return {
      type: 'array',
      items: item && typeof item === 'object' && item.type ? { type: item.type } : {},
    };
  }
  const next: JsonSchema = property.type ? { type: property.type } : {};
  if (property.enum) next.enum = property.enum;
  return next;
}

function mergeBranchProperty(
  root: JsonSchema,
  properties: Record<string, JsonSchema>,
  key: string,
  value: JsonSchema,
) {
  const property = resolveSchemaProperty(root, value);
  if (!property) return;
  if (property.const !== undefined) {
    const previous = properties[key]?.enum ?? [];
    properties[key] = { type: 'string', enum: [...previous, property.const] };
  } else if (!properties[key]) {
    properties[key] = buildShallowProperty(property);
  }
  const description = value.description ?? property.description;
  if (description) properties[key].description ??= description;
}

function branchConstTag(branch: JsonSchema): string | undefined {
  const tag = Object.values(branch.properties ?? {}).find(
    (v) => typeof v === 'object' && typeof v.const === 'string',
  );
  return tag && typeof tag === 'object' && typeof tag.const === 'string' ? tag.const : undefined;
}

function mergeBranchSchema(
  root: JsonSchema,
  branch: JsonSchema,
  properties: Record<string, JsonSchema>,
  usage: Map<string, string[]>,
) {
  const tag = branchConstTag(branch);
  for (const [key, value] of Object.entries(branch.properties ?? {})) {
    if (tag) usage.set(key, [...(usage.get(key) ?? []), tag]);
    if (typeof value === 'object') mergeBranchProperty(root, properties, key, value);
  }
}

function applyBranchUsageDescriptions(
  properties: Record<string, JsonSchema>,
  usage: Map<string, string[]>,
  branchCount: number,
) {
  for (const [key, tags] of usage) {
    const description = tags.join('/');
    if (properties[key] && tags.length < branchCount && description.length <= 30) {
      properties[key].description ??= description;
    }
  }
}

/** tools/list 仅展示参数名和浅层类型。完整对象和分支约束由同一权威契约验证。 */
export function mcpInputSchemaFor(name: VideoToolName): Tool['inputSchema'] {
  const schema = z.toJSONSchema(VideoToolSchemas[name].input, { io: 'input' });
  const branches = schema.oneOf ?? schema.anyOf ?? [schema];
  const properties: Record<string, JsonSchema> = {};
  const required = new Set(branches[0]?.required ?? []);
  const usage = new Map<string, string[]>();
  for (const branch of branches) {
    for (const field of required) if (!branch.required?.includes(field)) required.delete(field);
    mergeBranchSchema(schema, branch, properties, usage);
  }
  applyBranchUsageDescriptions(properties, usage, branches.length);
  return {
    type: 'object',
    properties: z.record(z.string(), z.json()).parse(properties),
    ...(required.size ? { required: [...required] } : {}),
    additionalProperties: false,
  };
}

/** 提供字段位置及中文纠错说明；错分支和未识别字段同样经此入口返回。 */
export function formatToolInputError(name: VideoToolName, error: z.ZodError): string {
  const details = error.issues
    .slice(0, 6)
    .map((issue) => {
      const path = issue.path.join('.');
      if (issue.code === 'invalid_union' && 'options' in issue && Array.isArray(issue.options))
        return path + ' 请从以下值中选择：' + issue.options.join('、');
      if (
        name === 'preview' &&
        issue.code === 'unrecognized_keys' &&
        'keys' in issue &&
        Array.isArray(issue.keys) &&
        issue.keys.includes('clipId')
      ) {
        return (
          issue.message +
          '（frames 模式只按全局 frameIndices 抽帧，不接受 clipId；按片段查看请改用 mode: "storyboard"）'
        );
      }
      return path ? path + '：' + issue.message : issue.message;
    })
    .join('；');
  return '工具 ' + name + ' 参数校验失败：' + details;
}

/** 清理模型在扁平参数中顺手填入的空字符串占位，避免无害空值打断批量配音。 */
function normalizeVideoToolInput(name: VideoToolName, input: unknown): unknown {
  if (name !== 'propose_narration' || !input || typeof input !== 'object' || Array.isArray(input)) {
    return input;
  }
  const record = input as Record<string, unknown>;
  if (record.mode !== 'synthesize') return input;
  const cleaned = { ...record };
  for (const key of ['text', 'takeLabel', 'voice'] as const) {
    if (typeof cleaned[key] === 'string' && cleaned[key].trim() === '') delete cleaned[key];
  }
  return cleaned;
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
