import {
  formatShortCardId,
  VideoToolSchemas,
  type ModificationCard,
  type VideoToolName,
} from '@linetest/contracts';
import { z } from 'zod';

const TIMELINE_COMMAND_TYPES = [
  'add_clip',
  'remove_clip',
  'move_clip',
  'trim_clip',
  'split_clip',
  'set_aspect_ratio',
  'set_visual_theme',
  'add_take',
  'switch_take',
  'remove_take',
  'set_anchor',
  'set_transform',
  'add_effect',
  'update_effect',
  'remove_effect',
  'add_transition',
  'update_transition',
  'remove_transition',
  'update_primitive',
  'add_annotation',
  'update_annotation',
  'add_track',
  'set_track_audio',
  'set_audio_mix',
  'set_pronunciation_dict',
  'set_media_playback',
] as const;

const PRIMITIVE_KINDS = [
  'code_stepper',
  'terminal_box',
  'diagram_graph',
  'matrix_grid',
  'queue_track',
  'callout_card',
  'math_formula',
  'data_chart',
  'quote_card',
  'compare_table',
  'metric_hud',
  'pip_frame',
  'mascot_badge',
  'kanban_board',
  'pack_widget',
] as const;

/**
 * 面向 MCP `tools/list` 的精简输入契约：
 * 仅对深度嵌套展开极庞大的 3 个工具做结构压平，把总 Schema 从 ~106 KB 压至 ~15 KB 以节省每轮上下文；
 * 实际执行仍经 `VideoToolSchemas[name].input` 做 100% 严格校验。
 */
const COMPACT_MCP_INPUTS: Partial<Record<VideoToolName, z.ZodType>> = {
  propose_timeline_edit: z.object({
    summary: z.string().min(1).describe('修改卡摘要'),
    commands: z
      .array(
        z
          .object({
            type: z
              .enum(TIMELINE_COMMAND_TYPES)
              .describe('结构化编辑命令类型；嵌套原语/特效字段详见 get_editing_guide'),
          })
          .passthrough(),
      )
      .min(1),
    tunableParams: z.array(z.record(z.string(), z.unknown())).optional(),
    stagingScenePaths: z.array(z.string()).optional(),
    supersedesCardId: z
      .string()
      .min(1)
      .optional()
      .describe('返修旧待审卡时传入完整 cardId 或 8 位短 ID 取代旧卡'),
  }),
  propose_primitive_scene: z.object({
    summary: z.string().min(1),
    clipId: z.string().min(1),
    takeId: z.string().min(1),
    label: z.string().min(1),
    supersedesCardId: z
      .string()
      .min(1)
      .optional()
      .describe('返修旧待审卡时传入完整 cardId 或 8 位短 ID 取代旧卡'),
    scene: z.object({
      kind: z.literal('primitive_scene'),
      objects: z
        .array(
          z
            .object({
              id: z.string().min(1),
              kind: z
                .enum(PRIMITIVE_KINDS)
                .describe('原语类型；字段示例见 get_editing_guide({ topic: "primitives" })'),
            })
            .passthrough(),
        )
        .describe('原语对象数组'),
      actions: z.array(z.record(z.string(), z.unknown())).default([]),
    }),
  }),
  propose_effect: z.object({
    summary: z.string().min(1),
    edit: z
      .object({
        kind: z.enum(['effect', 'transition']),
        clipId: z.string().min(1).optional(),
        effect: z.record(z.string(), z.unknown()).optional(),
        transition: z.record(z.string(), z.unknown()).optional(),
      })
      .describe(
        'kind="effect" 传 clipId + effect；kind="transition" 传 transition；详细字段见 get_editing_guide({ topic: "primitives" })',
      ),
    supersedesCardId: z
      .string()
      .min(1)
      .optional()
      .describe('返修旧待审卡时传入完整 cardId 或 8 位短 ID 取代旧卡'),
  }),
  propose_storyboard_draft: z.object({
    summary: z.string().min(1).describe('粗剪修改卡摘要'),
    packId: z
      .enum([
        'tech_explainer_scifi',
        'editorial_paper_essay',
        'engineering_blueprint',
        'short_vertical_punch',
      ])
      .describe('导演风格套件 ID；详情先调 list_director_packs'),
    aspectRatio: z.enum(['16:9', '9:16']).optional(),
    includeBgm: z.boolean().default(true),
    pronunciationDict: z.array(z.record(z.string(), z.unknown())).optional(),
    scenes: z
      .array(
        z.object({
          title: z.string().min(1),
          durationSec: z.number().min(1.5).max(20).optional(),
          narration: z.string().min(1).optional(),
          secondaryNarration: z.string().min(1).optional(),
          visual: z
            .object({
              kind: z.enum(['template', 'primitive']),
              templateId: z.string().optional(),
              props: z.record(z.string(), z.unknown()).optional(),
              scene: z.record(z.string(), z.unknown()).optional(),
            })
            .passthrough()
            .describe('kind="template" 传 templateId + props；kind="primitive" 传 PrimitiveScene'),
        }),
      )
      .min(1)
      .max(8),
    supersedesCardId: z
      .string()
      .min(1)
      .optional()
      .describe('返修旧待审卡时传入完整 cardId 或 8 位短 ID 取代旧卡'),
  }),
};

/** 取得注册到 MCP `tools/list` 的精简输入 Schema。 */
export function mcpInputSchemaFor(name: VideoToolName): z.ZodType {
  return COMPACT_MCP_INPUTS[name] ?? VideoToolSchemas[name].input;
}

const GUIDE_TOPIC_BY_TOOL: Partial<Record<VideoToolName, string>> = {
  propose_timeline_edit: 'workflow',
  propose_primitive_scene: 'primitives',
  propose_scene_template: 'primitives',
  propose_refresh_scene_templates: 'primitives',
  propose_effect: 'primitives',
  propose_custom_scene: 'custom_scene',
  propose_storyboard_draft: 'workflow',
  propose_audio_package: 'timing_audio',
  propose_portrait_reflow: 'portrait_short',
  propose_trim_capture_idles: 'capture_packaging',
};

/** 将 Zod 校验错误转为面向智能体的可执行纠错说明，避免晦涩堆栈造成重试死循环。 */
export function formatToolInputError(name: VideoToolName, error: z.ZodError): string {
  const details = error.issues
    .slice(0, 6)
    .map((issue) => {
      const path = issue.path.length ? issue.path.join('.') : '(root)';
      return `${path}: ${issue.message}`;
    })
    .join('；');
  const topic = GUIDE_TOPIC_BY_TOOL[name];
  const hint = topic ? ` 可先调用 get_editing_guide({ topic: "${topic}" }) 查阅字段示例。` : '';
  return `工具 ${name} 参数校验失败：${details}。${hint}`;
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
  // 素材工具的时间与理解数据原样返回，JPEG 只出现在 MCP 图片块中。
  if (Array.isArray(parsed.sourceFrames)) {
    const frames = parsed.sourceFrames as {
      requestedSec: number;
      ptsSec: number;
      image: { mimeType: string; data: string };
    }[];
    const summary = {
      assetId: parsed.assetId,
      sourceFrames: frames.map(({ requestedSec, ptsSec }) => ({ requestedSec, ptsSec })),
    };
    return {
      structuredContent: summary,
      content: [
        ...frames.map(({ image }) => ({ type: 'image' as const, ...image })),
        { type: 'text' as const, text: JSON.stringify(summary) },
      ],
    };
  }
  if ('analysis' in parsed && parsed.contactSheet) {
    const image = parsed.contactSheet as { mimeType: string; data: string };
    const summary = { ...parsed, contactSheet: true };
    return {
      structuredContent: summary,
      content: [
        { type: 'image' as const, ...image },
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
