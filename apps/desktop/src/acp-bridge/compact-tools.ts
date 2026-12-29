import {
  formatShortCardId,
  FrameImageSchema,
  variableAffectedClips,
  type FrameImage,
  type ModificationCard,
  type VideoToolOutput,
} from '@linetest/contracts';
import { sanitizeExtraToolOutput } from './tool-schema.js';

export {
  formatToolInputError,
  mcpInputSchemaFor,
  parseVideoToolInput,
  readOnlyVideoToolSpec,
  restoreExtraToolInputSchema,
  sanitizeExtraToolOutput,
} from './tool-schema.js';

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

function buildAssetAnalysisResult(parsed: Record<string, unknown>) {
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
      ...frames.map(({ image: frameImage }) => ({ type: 'image' as const, ...frameImage })),
      { type: 'text' as const, text: JSON.stringify(summary) },
    ],
  };
}

/** 按图片块顺序给出每组的实际帧号和时间。只列非空诊断，图片字节不进入文本或历史。 */
function buildBatchResult(value: Extract<VideoToolOutput<'preview_canvas'>, { frames: unknown }>) {
  const { frames, sheets = [], ...meta } = value;
  let offset = 0;
  const groups = sheets.map(({ frameCount, region, motionTrace }) => {
    const part = frames.slice(offset, offset + frameCount);
    offset += frameCount;
    const issues = part
      .filter((f) => f.issues.length)
      .map(({ frameIndex, issues }) => ({ frameIndex, issues }));
    return {
      region,
      ...(motionTrace && { motionTrace }),
      frameIndices: part.map((f) => f.frameIndex),
      timesSec: part.map((f) => Number(f.timeSec.toFixed(4))),
      ...(issues.length && { issues }),
    };
  });
  const summary = { ...meta, sheets: groups };
  const images = sheets.flatMap(({ image }) =>
    image ? [{ type: 'image' as const, ...image }] : [],
  );
  return {
    structuredContent: summary,
    content: [...images, { type: 'text' as const, text: JSON.stringify(summary) }],
  };
}

function buildFramesResult(parsed: Record<string, unknown>) {
  if (parsed.mode === 'batch')
    return buildBatchResult(
      parsed as Extract<VideoToolOutput<'preview_canvas'>, { frames: unknown }>,
    );

  const frames = parsed.frames as { image?: { mimeType: string; data: string } }[];
  const contactSheet = parsed.contactSheet as { mimeType: string; data: string } | undefined;
  // 仅分离图片，保留每帧的采样角色与整段审片提醒。
  const summary = {
    ...parsed,
    frames: frames.map((frame) => {
      const meta = { ...frame };
      delete meta.image;
      return meta;
    }),
    ...(contactSheet && { contactSheet: true }),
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

const BATCH_NOTICE_FIELDS = ['failedClips', 'clampedMainClips'] as const;

function buildCardResult(parsed: Record<string, unknown>) {
  const compacted = {
    ...parsed,
    card: compactModificationCard(parsed.card as ModificationCard),
  };
  // 批量配音部分完成或主画被钳位时，在文本首行显式输出中文摘要供导演核对与汇报。
  const hasBatchNotice = BATCH_NOTICE_FIELDS.some((key) => {
    const list = parsed[key];
    return Array.isArray(list) && list.length > 0;
  });
  const summaryPrefix =
    hasBatchNotice && typeof parsed.message === 'string' && parsed.message.trim().length > 0
      ? `${parsed.message.trim()}\n`
      : '';
  return {
    structuredContent: compacted,
    content: [{ type: 'text' as const, text: `${summaryPrefix}${JSON.stringify(compacted)}` }],
  };
}

/** 插件只允许顶层拼图作为图片。先分离再清理其余二进制，避免长 Base64 被通用省略逻辑吞掉。 */
export function splitPluginContactSheet(value: unknown) {
  if (value && typeof value === 'object' && 'contactSheet' in value) {
    const sheet = FrameImageSchema.safeParse(value.contactSheet);
    if (sheet.success) return { summary: { ...value, contactSheet: true }, image: sheet.data };
  }
  return { summary: value };
}

/** 插件不借用核心工具的字段特权，仅公开已验证的拼图和清理后的 JSON。 */
export function buildPluginMcpToolResult(value: unknown) {
  const { summary, image } = splitPluginContactSheet(value);
  const cleaned = sanitizeExtraToolOutput(summary);
  const text = { type: 'text' as const, text: JSON.stringify(cleaned) ?? 'null' };
  if (!image) return { content: [text] };
  return {
    structuredContent: cleaned as Record<string, unknown>,
    content: [{ type: 'image' as const, ...image }, text],
  };
}

function buildBatchImportResult(parsed: Record<string, unknown>, items: unknown[]) {
  const images: FrameImage[] = [];
  const summary = {
    ...parsed,
    items: items.map((item) => {
      if (!item || typeof item !== 'object' || !('thumbnail' in item) || !item.thumbnail)
        return item;
      images.push(FrameImageSchema.parse(item.thumbnail));
      return { ...item, thumbnail: true };
    }),
  };
  return {
    structuredContent: summary,
    content: [
      ...images.map((image) => ({ type: 'image' as const, ...image })),
      { type: 'text' as const, text: JSON.stringify(summary) },
    ],
  };
}

/** 将已校验的宿主工具返回值格式化为低噪点、低 Token 的 MCP 响应。 */
export function buildCompactMcpToolResult(parsed: Record<string, unknown>) {
  if (typeof parsed.markdown === 'string' && Object.keys(parsed).length === 1) {
    return {
      structuredContent: parsed,
      content: [{ type: 'text' as const, text: parsed.markdown }],
    };
  }
  // 素材工具的时间与理解数据原样返回，JPEG 只出现在 MCP 图片块中。
  if ('analysis' in parsed || Array.isArray(parsed.sourceFrames)) {
    return buildAssetAnalysisResult(parsed);
  }
  // 抽帧 / 故事板返回：只通过独立 image 块传图，绝不向 structuredContent 或文本块塞入 Base64。
  if ('frames' in parsed && Array.isArray(parsed.frames)) {
    return buildFramesResult(parsed);
  }
  if ('contactSheet' in parsed) return buildPluginMcpToolResult(parsed);
  // 生成图片等带缩略图返回：将 thumbnail 作为独立 image 块发送，绝不把 Base64 塞进文本块。
  if ('thumbnail' in parsed && parsed.thumbnail && typeof parsed.thumbnail === 'object') {
    const thumbnail = parsed.thumbnail as { mimeType: string; data: string };
    const summary = { ...parsed, thumbnail: true };
    return {
      structuredContent: summary,
      content: [
        { type: 'image' as const, ...thumbnail },
        { type: 'text' as const, text: JSON.stringify(summary) },
      ],
    };
  }
  // 修改卡提案类返回：压缩 card 字段为极简回执，保留配音时长/重排告警等所有顶层摘要字段。
  if ('card' in parsed && parsed.card && typeof parsed.card === 'object') {
    return buildCardResult(parsed);
  }
  if (Array.isArray(parsed.items)) return buildBatchImportResult(parsed, parsed.items);
  return {
    structuredContent: parsed,
    content: [{ type: 'text' as const, text: JSON.stringify(parsed) }],
  };
}
