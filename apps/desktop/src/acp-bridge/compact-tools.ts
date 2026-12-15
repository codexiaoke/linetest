import {
  formatShortCardId,
  variableAffectedClips,
  type ModificationCard,
} from '@linetest/contracts';

export {
  formatToolInputError,
  mcpInputSchemaFor,
  parseVideoToolInput,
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

interface PreviewFrameSummaryItem {
  frameIndex: number;
  timeSec?: number;
  clipId?: string;
  clipTitle?: string;
  issues: unknown[];
  image?: { mimeType: string; data: string };
}

function summarizePreviewFrame(frame: PreviewFrameSummaryItem) {
  return {
    frameIndex: frame.frameIndex,
    ...(frame.timeSec !== undefined ? { timeSec: frame.timeSec } : {}),
    ...(frame.clipId !== undefined ? { clipId: frame.clipId } : {}),
    ...(frame.clipTitle !== undefined ? { clipTitle: frame.clipTitle } : {}),
    issues: frame.issues,
  };
}

function buildFramesResult(parsed: Record<string, unknown>) {
  const frames = parsed.frames as PreviewFrameSummaryItem[];
  const contactSheet = parsed.contactSheet as { mimeType: string; data: string } | undefined;
  const summary: Record<string, unknown> = {
    ...('mode' in parsed ? { mode: parsed.mode } : {}),
    ...('aspectRatio' in parsed ? { aspectRatio: parsed.aspectRatio } : {}),
    ...(parsed.previewPath ? { previewPath: parsed.previewPath } : {}),
    frames: frames.map(summarizePreviewFrame),
    ...(contactSheet ? { contactSheet: true } : {}),
    ...(parsed.imageNotice ? { imageNotice: parsed.imageNotice } : {}),
    ...(parsed.templateNotice ? { templateNotice: parsed.templateNotice } : {}),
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

function buildThumbnailResult(parsed: Record<string, unknown>) {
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
  )[] = hasValidThumb
    ? [{ type: 'image', mimeType: thumb.mimeType as string, data: thumb.data as string }]
    : [];
  content.push({ type: 'text', text: JSON.stringify(summary) });
  return { structuredContent: summary, content };
}

const BATCH_NOTICE_FIELDS = [
  'failedClips',
  'clampedMainClips',
  'occlusionRelaxedMainClipIds',
  'beatsNeedRealign',
] as const;

function buildCardResult(parsed: Record<string, unknown>) {
  const compacted = {
    ...parsed,
    card: compactModificationCard(parsed.card as ModificationCard),
  };
  // 批量配音部分完成、主画被钳位、因完全遮挡放开动画钳位或存在待重对齐 beats/stages 片段时，在文本首行显式输出中文摘要供导演核对与汇报。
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
    return buildAssetAnalysisResult(parsed);
  }
  // 抽帧 / 故事板返回：只通过独立 image 块传图，绝不向 structuredContent 或文本块塞入 Base64。
  if ('frames' in parsed && Array.isArray(parsed.frames)) {
    return buildFramesResult(parsed);
  }
  // 生成图片等带缩略图返回：将 thumbnail 作为独立 image 块发送，绝不把 Base64 塞进文本块，并同步压缩可选的 card。
  if ('thumbnail' in parsed && parsed.thumbnail && typeof parsed.thumbnail === 'object') {
    return buildThumbnailResult(parsed);
  }
  // 修改卡提案类返回：压缩 card 字段为极简回执，保留配音时长/重排告警等所有顶层摘要字段。
  if ('card' in parsed && parsed.card && typeof parsed.card === 'object') {
    return buildCardResult(parsed);
  }
  return {
    structuredContent: parsed,
    content: [{ type: 'text' as const, text: JSON.stringify(parsed) }],
  };
}
