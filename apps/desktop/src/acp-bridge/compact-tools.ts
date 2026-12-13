import type { Tool } from '@modelcontextprotocol/server';
import {
  formatShortCardId,
  variableAffectedClips,
  VideoToolSchemas,
  type ModificationCard,
  type VideoToolInput,
  type VideoToolName,
} from '@linetest/contracts';
import { z } from 'zod';

type JsonSchema = z.core.JSONSchema.BaseSchema;

/** tools/list 仅展示参数名和浅层类型。完整对象和分支约束由同一权威契约验证。 */
export function mcpInputSchemaFor(name: VideoToolName): Tool['inputSchema'] {
  const schema = z.toJSONSchema(VideoToolSchemas[name].input, { io: 'input' });
  const branches = schema.oneOf ?? schema.anyOf ?? [schema];
  const properties: Record<string, JsonSchema> = {};
  const required = new Set(branches[0]?.required ?? []);
  const usage = new Map<string, string[]>();
  for (const branch of branches) {
    const tag = Object.values(branch.properties ?? {}).find(
      (v) => typeof v === 'object' && typeof v.const === 'string',
    );
    for (const field of required) if (!branch.required?.includes(field)) required.delete(field);
    for (const [key, value] of Object.entries(branch.properties ?? {})) {
      if (tag && typeof tag === 'object' && typeof tag.const === 'string')
        usage.set(key, [...(usage.get(key) ?? []), tag.const]);
      if (typeof value !== 'object') continue;
      const property = value.$ref
        ? (schema.$defs?.[value.$ref.split('/').at(-1) ?? ''] ?? value)
        : value;
      if (typeof property !== 'object') continue;
      if (property.const !== undefined) {
        const previous = properties[key]?.enum ?? [];
        properties[key] = { type: 'string', enum: [...previous, property.const] };
      } else if (!properties[key]) {
        if (property.type === 'array') {
          const item = Array.isArray(property.items) ? undefined : property.items;
          properties[key] = {
            type: 'array',
            items: item && typeof item === 'object' && item.type ? { type: item.type } : {},
          };
        } else {
          properties[key] = property.type ? { type: property.type } : {};
          if (property.enum) properties[key].enum = property.enum;
        }
      }
      const description = value.description ?? property.description;
      if (description) properties[key].description ??= description;
    }
  }
  for (const [key, tags] of usage) {
    const description = tags.join(' / ');
    if (properties[key] && tags.length < branches.length && description.length <= 30)
      properties[key].description ??= description;
  }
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
      return path ? path + '：' + issue.message : issue.message;
    })
    .join('；');
  return '工具 ' + name + ' 参数校验失败：' + details;
}

/** 桥接端和宿主分别校验完整输入契约，并给出相同的中文纠错说明。 */
export function parseVideoToolInput<Name extends VideoToolName>(name: Name, input: unknown) {
  const checked = VideoToolSchemas[name].input.safeParse(input, {
    error: z.locales.zhCN().localeError,
  });
  if (!checked.success) throw new Error(formatToolInputError(name, checked.error));
  return checked.data as VideoToolInput<Name>;
}

/** 面向模型上下文的极简修改卡回执，携带与界面一致的短 ID，省略庞大的命令与逐词时间轴回显。 */
export interface CompactCardReceipt {
  cardId: string;
  shortId: string;
  status: ModificationCard['status'];
  summary: string;
  commandCount: number;
  affectedClipIds: string[];
  stagingScenePaths?: string[];
  supersedesCardId?: string;
  supersedesShortId?: string;
  supersededByCardId?: string;
  supersededByShortId?: string;
  withdrawnReason?: string;
  plan?: ModificationCard['plan'];
}

function collectAffectedClipIds(card: ModificationCard): string[] {
  const ids = new Set<string>();
  for (const cmd of card.commands) {
    if ('clipId' in cmd && typeof cmd.clipId === 'string') ids.add(cmd.clipId);
    if (cmd.type === 'add_clip') ids.add(cmd.clip.id);
    if (cmd.type === 'add_transition' || cmd.type === 'update_transition') {
      ids.add(cmd.transition.fromClipId);
      ids.add(cmd.transition.toClipId);
    }
  }
  for (const clip of variableAffectedClips(card)) ids.add(clip.id);
  return [...ids];
}

/** 压缩修改卡为极简回执；完整修改卡仍由宿主持有并渲染到桌面审阅界面。 */
export function compactModificationCard(card: ModificationCard): CompactCardReceipt {
  return {
    cardId: card.cardId,
    shortId: formatShortCardId(card.cardId),
    status: card.status,
    summary: card.summary,
    commandCount: card.commands.length,
    ...(card.plan && {
      plan: { ...card.plan, dependsOn: card.plan.dependsOn.map(formatShortCardId) },
    }),
    affectedClipIds: collectAffectedClipIds(card),
    ...(card.stagingScenePaths.length > 0
      ? { stagingScenePaths: [...card.stagingScenePaths] }
      : {}),
    ...(card.supersedesCardId
      ? {
          supersedesCardId: card.supersedesCardId,
          supersedesShortId: formatShortCardId(card.supersedesCardId),
        }
      : {}),
    ...(card.supersededByCardId
      ? {
          supersededByCardId: card.supersededByCardId,
          supersededByShortId: formatShortCardId(card.supersededByCardId),
        }
      : {}),
    ...(card.withdrawnReason ? { withdrawnReason: card.withdrawnReason } : {}),
  };
}

/** 将已校验的宿主工具返回值格式化为低噪点、低 Token 的 MCP 响应。 */
export function buildCompactMcpToolResult(parsed: Record<string, unknown>) {
  if (typeof parsed.markdown === 'string') {
    return {
      structuredContent: parsed,
      content: [{ type: 'text' as const, text: parsed.markdown }],
    };
  }
  // 素材工具的时间与理解数据原样返回，JPEG 只出现在 MCP 图片块中。
  if ('analysis' in parsed || Array.isArray(parsed.sourceFrames)) {
    const frames = (parsed.sourceFrames ?? []) as {
      requestedSec: number;
      ptsSec: number;
      image: { mimeType: string; data: string };
    }[];
    const image = parsed.image as { mimeType: string; data: string } | undefined;
    const sheet = parsed.contactSheet as { mimeType: string; data: string } | undefined;
    const summary = {
      ...parsed,
      ...(image && { image: true }),
      ...(sheet && { contactSheet: true }),
      ...(Array.isArray(parsed.sourceFrames) && {
        sourceFrames: frames.map(({ requestedSec, ptsSec }) => ({ requestedSec, ptsSec })),
      }),
    };
    return {
      structuredContent: summary,
      content: [
        ...(image ? [{ type: 'image' as const, ...image }] : []),
        ...(sheet ? [{ type: 'image' as const, ...sheet }] : []),
        ...frames.map(({ image }) => ({ type: 'image' as const, ...image })),
        { type: 'text' as const, text: JSON.stringify(summary) },
      ],
    };
  }
  // 抽帧 / 故事板返回：只通过独立 image 块传图，绝不向 structuredContent 或文本块塞入 Base64。
  if ('frames' in parsed && Array.isArray(parsed.frames)) {
    const frames = parsed.frames as {
      frameIndex: number;
      timeSec?: number;
      clipId?: string;
      clipTitle?: string;
      issues: unknown[];
      image?: { mimeType: string; data: string };
    }[];
    const contactSheet = parsed.contactSheet as { mimeType: string; data: string } | undefined;
    const summary: Record<string, unknown> = {
      ...('mode' in parsed ? { mode: parsed.mode } : {}),
      ...('aspectRatio' in parsed ? { aspectRatio: parsed.aspectRatio } : {}),
      ...('previewPath' in parsed && parsed.previewPath ? { previewPath: parsed.previewPath } : {}),
      frames: frames.map((frame) => ({
        frameIndex: frame.frameIndex,
        ...(frame.timeSec !== undefined ? { timeSec: frame.timeSec } : {}),
        ...(frame.clipId !== undefined ? { clipId: frame.clipId } : {}),
        ...(frame.clipTitle !== undefined ? { clipTitle: frame.clipTitle } : {}),
        issues: frame.issues,
      })),
      ...(contactSheet ? { contactSheet: true } : {}),
      ...(parsed.imageNotice ? { imageNotice: parsed.imageNotice } : {}),
      ...('templateNotice' in parsed && parsed.templateNotice
        ? { templateNotice: parsed.templateNotice }
        : {}),
    };
    const images = contactSheet
      ? [{ type: 'image' as const, mimeType: contactSheet.mimeType, data: contactSheet.data }]
      : frames.flatMap((frame) =>
          frame.image
            ? [{ type: 'image' as const, mimeType: frame.image.mimeType, data: frame.image.data }]
            : [],
        );
    return {
      structuredContent: summary,
      content: [...images, { type: 'text' as const, text: JSON.stringify(summary) }],
    };
  }

  // 生成图片等带缩略图返回：将 thumbnail 作为独立 image 块发送，绝不把 Base64 塞进文本块，并同步压缩可选的 card。
  if ('thumbnail' in parsed && parsed.thumbnail && typeof parsed.thumbnail === 'object') {
    const thumb = parsed.thumbnail as { mimeType?: unknown; data?: unknown };
    const summary: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (key === 'thumbnail') continue;
      summary[key] =
        key === 'card' && value && typeof value === 'object'
          ? compactModificationCard(value as ModificationCard)
          : value;
    }
    const hasValidThumb =
      typeof thumb.mimeType === 'string' && typeof thumb.data === 'string' && thumb.data.length > 0;
    if (hasValidThumb) summary.thumbnail = true;
    const content: (
      { type: 'image'; mimeType: string; data: string } | { type: 'text'; text: string }
    )[] = [];
    if (hasValidThumb) {
      content.push({
        type: 'image',
        mimeType: thumb.mimeType as string,
        data: thumb.data as string,
      });
    }
    content.push({ type: 'text', text: JSON.stringify(summary) });
    return { structuredContent: summary, content };
  }

  // 修改卡提案类返回：压缩 card 字段为极简回执，保留配音时长/重排告警等所有顶层摘要字段。
  if ('card' in parsed && parsed.card && typeof parsed.card === 'object') {
    const compacted = {
      ...parsed,
      card: compactModificationCard(parsed.card as ModificationCard),
    };
    // 批量配音部分完成、主画被钳位、因完全遮挡放开动画钳位或存在待重对齐 beats/stages 片段时，在文本首行显式输出中文摘要供导演核对与汇报。
    const hasBatchNotice =
      ('failedClips' in parsed &&
        Array.isArray(parsed.failedClips) &&
        parsed.failedClips.length > 0) ||
      ('clampedMainClips' in parsed &&
        Array.isArray(parsed.clampedMainClips) &&
        parsed.clampedMainClips.length > 0) ||
      ('occlusionRelaxedMainClipIds' in parsed &&
        Array.isArray(parsed.occlusionRelaxedMainClipIds) &&
        parsed.occlusionRelaxedMainClipIds.length > 0) ||
      ('beatsNeedRealign' in parsed &&
        Array.isArray(parsed.beatsNeedRealign) &&
        parsed.beatsNeedRealign.length > 0);
    const summaryPrefix =
      hasBatchNotice && typeof parsed.message === 'string' && parsed.message.trim().length > 0
        ? `${parsed.message.trim()}\n`
        : '';
    return {
      structuredContent: compacted,
      content: [{ type: 'text' as const, text: `${summaryPrefix}${JSON.stringify(compacted)}` }],
    };
  }

  return {
    structuredContent: parsed,
    content: [{ type: 'text' as const, text: JSON.stringify(parsed) }],
  };
}

function isSerializedByteMap(record: Record<string, unknown>): number | undefined {
  const keys = Object.keys(record);
  if (keys.length < 64) return undefined;
  // 采样校验前 16 个与末尾键，识别 JSON.stringify(Uint8Array) 产生的 {"0":137,"1":80,...} 巨型字节表。
  const sampleCount = Math.min(16, keys.length);
  for (let i = 0; i < sampleCount; i++) {
    const key = String(i);
    const val = record[key];
    if (typeof val !== 'number' || !Number.isInteger(val) || val < 0 || val > 255) {
      return undefined;
    }
  }
  const lastVal = record[String(keys.length - 1)];
  if (typeof lastVal !== 'number' || !Number.isInteger(lastVal) || lastVal < 0 || lastVal > 255) {
    return undefined;
  }
  return keys.length;
}

/** 清理第三方插件工具返回中的原始二进制字节或超长 Base64 载荷，防止撑爆模型上下文。 */
export function sanitizeExtraToolOutput(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (
      value.length > 4096 &&
      (/^(?:data:[^;]+;base64,)?[A-Za-z0-9+/=\s]+$/.test(value.slice(0, 256)) ||
        value.startsWith('data:image/'))
    ) {
      return `[base64 omitted: ${value.length} chars]`;
    }
    return value;
  }
  if (value instanceof Uint8Array || ArrayBuffer.isView(value)) {
    return `[binary omitted: ${value.byteLength} bytes]`;
  }
  if (Array.isArray(value)) {
    if (
      value.length >= 64 &&
      value
        .slice(0, 16)
        .every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 255)
    ) {
      return `[binary omitted: ${value.length} bytes]`;
    }
    return value.map((item) => sanitizeExtraToolOutput(item, depth + 1));
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (record.type === 'Buffer' && Array.isArray(record.data)) {
      return `[binary omitted: ${record.data.length} bytes]`;
    }
    const byteMapLength = isSerializedByteMap(record);
    if (byteMapLength !== undefined) {
      return `[binary omitted: ${byteMapLength} bytes]`;
    }
    const cleaned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      cleaned[k] = sanitizeExtraToolOutput(v, depth + 1);
    }
    return cleaned;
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
