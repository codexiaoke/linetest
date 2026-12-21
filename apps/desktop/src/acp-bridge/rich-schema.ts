import { VideoToolSchemas } from '@linetest/contracts';
import { z } from 'zod';

type JsonSchema = z.core.JSONSchema.BaseSchema;
type JsonObject = Record<string, z.JSONType>;

const parametersSchema = z.record(z.string(), z.json());
const SCALAR_KEYS = [
  'type',
  'description',
  'enum',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'exclusiveMinimum',
] as const;
const MAX_NESTING_DEPTH = 6;
// update_clip 的可清空修饰经过多层联合，需保留到 zoom.target 的矩形坐标。
const TIMELINE_NESTING_DEPTH = 9;
const MAX_INLINE_UNION_BRANCHES = 6;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asSchema(value: unknown): JsonSchema | undefined {
  return isRecord(value) ? (value as JsonSchema) : undefined;
}

function normalizeConst(value: string | number | boolean | null, description?: string): JsonSchema {
  const kind = typeof value;
  const out: JsonSchema = { enum: [value] };
  if (kind === 'string' || kind === 'number' || kind === 'boolean') out.type = kind;
  if (description) out.description = description;
  return out;
}

function copyNumericBounds(node: JsonSchema, out: JsonSchema) {
  if (typeof node.minimum === 'number' && node.minimum > Number.MIN_SAFE_INTEGER) {
    out.minimum = node.minimum;
  }
  if (typeof node.maximum === 'number' && node.maximum < Number.MAX_SAFE_INTEGER) {
    out.maximum = node.maximum;
  }
}

function branchDiscriminator(branch: JsonSchema): { key: string; value: string } | undefined {
  for (const [key, prop] of Object.entries(branch.properties ?? {})) {
    const schema = asSchema(prop);
    if (
      Array.isArray(schema?.enum) &&
      schema.enum.length === 1 &&
      typeof schema.enum[0] === 'string'
    ) {
      return { key, value: schema.enum[0] };
    }
  }
  return undefined;
}

function mergeProperty(previous: JsonSchema | undefined, next: JsonSchema): JsonSchema {
  if (!previous) return { ...next };
  if (Array.isArray(previous.enum) && Array.isArray(next.enum)) {
    return { ...previous, enum: [...new Set([...previous.enum, ...next.enum])] };
  }
  if (JSON.stringify(previous).length < JSON.stringify(next).length) {
    return {
      ...next,
      ...(previous.description && !next.description ? { description: previous.description } : {}),
    };
  }
  return previous;
}

function annotateBranchProperties(
  properties: Record<string, JsonSchema>,
  usage: Map<string, string[]>,
  branchCount: number,
) {
  for (const [key, tags] of usage) {
    const unique = [...new Set(tags)];
    const prop = properties[key];
    if (!prop || unique.length >= branchCount || unique.length > 4) continue;
    const tagList = unique.join('/');
    const current = prop.description ?? '';
    if (current.includes(tagList)) continue;
    prop.description = current ? `仅 ${tagList} 模式；${current}` : `仅 ${tagList} 模式`;
  }
}

function collectBranchProperties(
  branch: JsonSchema,
  tagValue: string | undefined,
  properties: Record<string, JsonSchema>,
  usage: Map<string, string[]>,
) {
  for (const [key, raw] of Object.entries(branch.properties ?? {})) {
    const schema = asSchema(raw);
    if (!schema) continue;
    if (tagValue) usage.set(key, [...(usage.get(key) ?? []), tagValue]);
    properties[key] = mergeProperty(properties[key], schema);
  }
}

/** 将顶层或超宽判别联合规整为全厂商兼容的 type=object Schema，同时保留各属性完整嵌套结构与分支说明。 */
function mergeObjectBranches(branches: JsonSchema[], description?: string): JsonSchema {
  const properties: Record<string, JsonSchema> = {};
  const required = new Set(branches[0]?.required ?? []);
  const usage = new Map<string, string[]>();
  const branchHints: string[] = [];
  for (const branch of branches) {
    for (const field of required) if (!branch.required?.includes(field)) required.delete(field);
    const tag = branchDiscriminator(branch);
    if (tag) {
      const extras = (branch.required ?? []).filter((field) => field !== tag.key);
      branchHints.push(`${tag.value}(${extras.join(',')})`);
    }
    collectBranchProperties(branch, tag?.value, properties, usage);
  }
  annotateBranchProperties(properties, usage, branches.length);
  const modeHint =
    branchHints.length > 1 && branchHints.length <= 8 ? `分支必填：${branchHints.join(' | ')}` : '';
  const mergedDescription = [description, modeHint].filter(Boolean).join('；');
  return {
    type: 'object',
    properties,
    ...(required.size ? { required: [...required] } : {}),
    additionalProperties: false,
    ...(mergedDescription ? { description: mergedDescription } : {}),
  };
}

interface WalkContext {
  defs: Record<string, JsonSchema>;
  depth: number;
  maxDepth: number;
  seenRefs: ReadonlySet<string>;
}

function normalizeNode(node: JsonSchema, ctx: WalkContext): JsonSchema {
  if (node.$ref) {
    const refKey = node.$ref.split('/').at(-1);
    if (!refKey || ctx.seenRefs.has(refKey) || !ctx.defs[refKey]) return {};
    const seenRefs = new Set(ctx.seenRefs);
    seenRefs.add(refKey);
    return normalizeNode(ctx.defs[refKey], { ...ctx, seenRefs });
  }
  if (node.const !== undefined) return normalizeConst(node.const, node.description);
  const union = node.oneOf ?? node.anyOf;
  if (Array.isArray(union)) return normalizeUnion(union, node.description, ctx);
  return normalizeLeaf(node, ctx);
}

function normalizeUnion(
  branches: JsonSchema[],
  description: string | undefined,
  ctx: WalkContext,
): JsonSchema {
  const nextCtx = { ...ctx, depth: ctx.depth + 1 };
  const resolved = branches.map((branch) => normalizeNode(branch, nextCtx));
  const allObjects = resolved.every(
    (branch) => branch.type === 'object' && Boolean(branch.properties),
  );
  if (
    allObjects &&
    (ctx.depth === 0 || resolved.length > MAX_INLINE_UNION_BRANCHES || ctx.depth >= 4)
  ) {
    return mergeObjectBranches(resolved, description);
  }
  return { anyOf: resolved, ...(description ? { description } : {}) };
}

function normalizeObjectProperties(
  rawProps: Record<string, unknown>,
  nextCtx: WalkContext,
): Record<string, JsonSchema> {
  const properties: Record<string, JsonSchema> = {};
  for (const [key, raw] of Object.entries(rawProps)) {
    const schema = asSchema(raw);
    if (schema) properties[key] = normalizeNode(schema, nextCtx);
  }
  return properties;
}

function normalizeArray(node: JsonSchema, out: JsonSchema, nextCtx: WalkContext) {
  // 秒区间和截图窗口是定长数值元组，兼容只理解 items 的模型端，不改写插件的混合元组。
  if (
    node.prefixItems?.length &&
    node.prefixItems.every((item) => asSchema(item)?.type === 'number') &&
    node.items === false
  ) {
    out.minItems = out.maxItems = node.prefixItems.length;
    out.items = normalizeNode(asSchema(node.prefixItems[0]) ?? {}, nextCtx);
    return;
  }
  const itemSchema = asSchema(node.items);
  if (itemSchema) {
    out.items =
      nextCtx.depth > nextCtx.maxDepth
        ? { type: itemSchema.type ?? 'object' }
        : normalizeNode(itemSchema, nextCtx);
  }
}

function normalizeLeaf(node: JsonSchema, ctx: WalkContext): JsonSchema {
  const out: JsonSchema = {};
  for (const key of SCALAR_KEYS) {
    if (node[key] !== undefined) Object.assign(out, { [key]: node[key] });
  }
  copyNumericBounds(node, out);
  const nextCtx = { ...ctx, depth: ctx.depth + 1 };
  if (node.type === 'array') normalizeArray(node, out, nextCtx);
  if (node.type === 'object') {
    if (node.properties && ctx.depth < ctx.maxDepth) {
      out.properties = normalizeObjectProperties(node.properties, nextCtx);
      if (Array.isArray(node.required) && node.required.length) out.required = node.required;
    }
    if (node.additionalProperties === false) out.additionalProperties = false;
    const values = asSchema(node.additionalProperties);
    if (values && !values.$ref && ctx.depth < ctx.maxDepth)
      out.additionalProperties = normalizeNode(values, nextCtx);
  }
  return out;
}

/** 为内置导演与外部 ACP 桥共同生成完整、无 $ref 且顶层恒为 object 的参数 Schema。 */
export function richDirectorParameters(schema: z.ZodType): JsonObject {
  // 内置导演直接调用此入口。只裁剪时间轴契约，插件同名属性必须保留。
  const isTimeline = schema === VideoToolSchemas.edit_timeline.input;
  if (isTimeline) {
    schema = z.object(VideoToolSchemas.edit_timeline.input.shape).omit({ commands: true });
  }
  const raw = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });
  const defs: Record<string, JsonSchema> = {};
  for (const [key, value] of Object.entries(raw.$defs ?? {})) {
    const def = asSchema(value);
    if (def) defs[key] = def;
  }
  return parametersSchema.parse(
    normalizeNode(raw, {
      defs,
      depth: 0,
      maxDepth: isTimeline ? TIMELINE_NESTING_DEPTH : MAX_NESTING_DEPTH,
      seenRefs: new Set(),
    }),
  );
}
