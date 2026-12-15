import { randomUUID } from 'node:crypto';
import type {
  AssetRecord,
  EditProposal,
  ProposedCommand,
  VideoToolInput,
  WorkCommand,
  WorkDocument,
} from '@linetest/contracts';
import {
  ClipSchema,
  EditProposalSchema,
  MediaBranches,
  ProjectedWorkSchema,
  createMediaClip,
  mediaTrackKind,
} from '@linetest/contracts';
import type { PluginMedia } from '@linetest/plugin-sdk';
import { encodeInspectionImage } from '../../../domains/export/index.js';
import { ingestAsset, ingestGeneratedMedia } from '../../../domains/media/index.js';
import { createToolContext, directorAssetPath, type ToolContext } from '../tool-context.js';
import { proposeMediaPlacement } from './media-placement.js';

type AddMediaInput = VideoToolInput<'add_media'>;

/** 经插件拉取或生成媒体，统一归档登记后按需生成入轨修改卡。 */
function buildPlacedClip(options: {
  asset: Parameters<typeof createMediaClip>[0]['asset'];
  title: string;
  startTick: number;
  takeId: string;
  durationTicks?: number | undefined;
  takeLabel?: string | undefined;
}) {
  const rawClip = createMediaClip({
    asset: options.asset,
    title: options.title,
    startTick: options.startTick,
    id: randomUUID(),
    takeId: options.takeId,
  });
  if (options.durationTicks === undefined && !options.takeLabel) return rawClip;
  return ClipSchema.parse({
    ...rawClip,
    range:
      options.durationTicks !== undefined
        ? { startTick: options.startTick, endTick: options.startTick + options.durationTicks }
        : rawClip.range,
    takes: rawClip.takes.map((item, idx) =>
      idx === 0 && options.takeLabel ? { ...item, label: options.takeLabel } : item,
    ),
  });
}

function validatePlacementTargets(work: WorkDocument, parsed: AddMediaInput) {
  const isGenerate = parsed.source === 'generate';
  // 拉取或生成前先验证用户指定的目标片段或轨道是否存在及定稿锁，避免浪费外部调用或污染资产表。
  if (parsed.clipId) {
    const targetTrack = work.tracks.find((t) => t.clips.some((c) => c.id === parsed.clipId));
    const targetClip = targetTrack?.clips.find((c) => c.id === parsed.clipId);
    if (!targetTrack || !targetClip) throw new Error('找不到目标片段：' + parsed.clipId);
    if (targetClip.locks.locked || targetClip.locks.elementIds.length > 0)
      throw new Error('目标片段已定稿，无法替换：' + parsed.clipId);
    if (isGenerate && (targetTrack.kind === 'audio' || targetTrack.kind === 'voice'))
      throw new Error('生成图片需要目标画面片段');
  }
  if (parsed.trackId) {
    const targetTrack = work.tracks.find((t) => t.id === parsed.trackId);
    if (!targetTrack) throw new Error('找不到目标轨道：' + parsed.trackId);
    if (isGenerate && (targetTrack.kind === 'audio' || targetTrack.kind === 'voice'))
      throw new Error('生成图片不能插入音频或人声轨');
  }
}

function requestsMediaPlacement(parsed: AddMediaInput): boolean {
  return Boolean(
    parsed.clipId ||
    parsed.trackId ||
    parsed.startTick !== undefined ||
    parsed.durationTicks !== undefined ||
    parsed.clipTitle ||
    parsed.takeId ||
    parsed.takeLabel ||
    parsed.summary,
  );
}

async function acquireIncomingMedia(
  ctx: ToolContext,
  parsed: AddMediaInput,
): Promise<{ media?: PluginMedia; localAbsolutePath?: string }> {
  const { services, request } = ctx;
  if (parsed.source === 'local') {
    if (!services.resolveAuthorizedFile) {
      throw new Error('当前作品还没有授权素材文件夹，请用户在输入框中添加或拖入素材文件夹。');
    }
    const resolved = services.resolveAuthorizedFile(parsed.folderId, parsed.relativePath);
    return { localAbsolutePath: resolved.absolutePath };
  }
  if (parsed.source === 'generate') {
    if (!services.generatePluginImage) {
      throw new Error(
        '还没有接入图片生成服务，请用户在「设置 → 扩展能力」里启用并配置图片生成插件。',
      );
    }
    return { media: await services.generatePluginImage(parsed.pluginId, parsed.prompt, request) };
  }
  if (!services.fetchPluginMedia) {
    throw new Error(
      '还没有接入素材源服务，请用户在「设置 → 扩展能力」里启用并配置素材源插件；也可以用 request_from_user（kind: pick_files）请用户从电脑里选素材。',
    );
  }
  return { media: await services.fetchPluginMedia(parsed.pluginId, parsed.itemId, request) };
}

interface IngestedMediaResult {
  asset: AssetRecord;
  commands: WorkCommand[];
  discard?: (() => void) | undefined;
}

async function ingestAcquiredMedia(
  ctx: ToolContext,
  currentWork: WorkDocument,
  acquired: { media?: PluginMedia; localAbsolutePath?: string },
): Promise<IngestedMediaResult> {
  if (acquired.localAbsolutePath) {
    return ingestAsset(ctx.editor.repo.directory, currentWork, acquired.localAbsolutePath, {
      type: 'import_asset',
      filePath: acquired.localAbsolutePath,
      signal: ctx.request,
    });
  }
  if (acquired.media) {
    return ingestGeneratedMedia(ctx.editor.repo.directory, currentWork, acquired.media, {
      signal: ctx.request,
    });
  }
  throw new Error('缺少待导入的媒体内容');
}

function assertCompatibleTrackKind(
  assetKind: AssetRecord['kind'],
  trackKind: string,
  forClip: boolean,
) {
  if (assetKind === 'audio' && trackKind !== 'audio') {
    throw new Error(forClip ? '音频素材只能替换音频轨上的片段' : '音频素材只能插入音频轨');
  }
  if (assetKind !== 'audio' && (trackKind === 'audio' || trackKind === 'voice')) {
    throw new Error(forClip ? '画面素材需要目标画面片段' : '画面素材只能插入画面轨道');
  }
}

function buildReplaceClipCommands(
  withAsset: WorkDocument,
  asset: AssetRecord,
  parsed: AddMediaInput,
  defaultTitle: string,
): ProposedCommand[] {
  const clipId = parsed.clipId;
  if (!clipId) return [];
  const targetTrack = withAsset.tracks.find((t) => t.clips.some((c) => c.id === clipId));
  if (!targetTrack) throw new Error('找不到目标片段：' + clipId);
  assertCompatibleTrackKind(asset.kind, targetTrack.kind, true);
  const takeId = parsed.takeId ?? randomUUID();
  const label = parsed.takeLabel ?? parsed.clipTitle ?? defaultTitle;
  const takeDraft = createMediaClip({
    asset,
    title: label,
    startTick: 0,
    id: randomUUID(),
    takeId,
  }).takes[0];
  if (!takeDraft) throw new Error('无法构建素材候选');
  return [
    { type: 'add_take', clipId, take: takeDraft },
    { type: 'switch_take', clipId, takeId },
  ];
}

function buildInsertClipCommands(
  ctx: ToolContext,
  withAsset: WorkDocument,
  asset: AssetRecord,
  options: { parsed: AddMediaInput; defaultTitle: string; disabledZooms: Set<string> },
): ProposedCommand[] {
  const { parsed, defaultTitle, disabledZooms } = options;
  const defaultKind = mediaTrackKind(asset.kind);
  if (!defaultKind) throw new Error('当前素材类型暂不支持直接入轨：' + asset.kind);
  const targetTrack = parsed.trackId
    ? withAsset.tracks.find((t) => t.id === parsed.trackId)
    : withAsset.tracks.find((t) => t.kind === defaultKind);
  if (parsed.trackId && !targetTrack) throw new Error('找不到目标轨道：' + parsed.trackId);
  if (targetTrack) assertCompatibleTrackKind(asset.kind, targetTrack.kind, false);
  const trackEnd = targetTrack
    ? ctx.editor.domain
        .resolve(withAsset)
        .clips.reduce(
          (end, clip) =>
            clip.trackId === targetTrack.id ? Math.max(end, clip.range.endTick) : end,
          0,
        )
    : 0;
  const clip = buildPlacedClip({
    asset,
    title: parsed.clipTitle ?? defaultTitle,
    startTick: parsed.startTick ?? trackEnd,
    takeId: parsed.takeId ?? randomUUID(),
    durationTicks: parsed.durationTicks,
    takeLabel: parsed.takeLabel,
  });
  if (parsed.source !== 'generate' && parsed.autoZoom === false) disabledZooms.add(clip.id);
  if (targetTrack) return [{ type: 'add_clip', trackId: targetTrack.id, clip }];
  const newTrackId = randomUUID();
  return [
    {
      type: 'add_track',
      track: {
        id: newTrackId,
        kind: defaultKind,
        title: defaultKind === 'audio' ? '素材音频' : '素材画面',
      },
    },
    { type: 'add_clip', trackId: newTrackId, clip },
  ];
}

function buildPlacementProposal(
  ctx: ToolContext,
  withAsset: WorkDocument,
  asset: AssetRecord,
  options: { parsed: AddMediaInput; disabledZooms: Set<string> },
): EditProposal {
  const { parsed, disabledZooms } = options;
  const isGenerate = parsed.source === 'generate';
  const defaultTitle = isGenerate ? '生成图片' : '引入素材';
  const defaultSummary = parsed.clipId
    ? isGenerate
      ? '为片段添加生成图片候选'
      : '为片段添加素材候选'
    : isGenerate
      ? '将生成图片加入时间轴'
      : '将素材加入时间轴';
  const commands = parsed.clipId
    ? buildReplaceClipCommands(withAsset, asset, parsed, defaultTitle)
    : buildInsertClipCommands(ctx, withAsset, asset, { parsed, defaultTitle, disabledZooms });
  const proposal = EditProposalSchema.parse({
    summary: parsed.summary ?? defaultSummary,
    commands,
  });
  // 先在内存投影验证提案合法性，失败时不污染资产表并回收归档文件。
  ctx.editor.domain.propose(withAsset, proposal);
  return proposal;
}

async function formatAddMediaOutput(
  ctx: ToolContext,
  parsed: AddMediaInput,
  ingested: IngestedMediaResult,
  options: { media?: PluginMedia | undefined; placement: Record<string, unknown> },
) {
  const deduplicated = ingested.commands.length === 0;
  const location = directorAssetPath(ingested.asset);
  if (parsed.source === 'generate' && options.media) {
    const fallbackMime = /\.jpe?g$/i.test(options.media.filename) ? 'image/jpeg' : 'image/png';
    const thumbnail = ctx.services.encodeThumbnail
      ? await ctx.services.encodeThumbnail(options.media.bytes, options.media.filename)
      : await encodeInspectionImage(options.media.bytes, 640, fallbackMime);
    return MediaBranches.generate.output.parse({
      assetId: ingested.asset.id,
      ...location,
      deduplicated,
      thumbnail,
      ...options.placement,
    });
  }
  return MediaBranches.plugin.output.parse({
    assetId: ingested.asset.id,
    kind: ingested.asset.kind,
    ...location,
    ...(ingested.asset.durationTicks !== undefined
      ? { durationTicks: ingested.asset.durationTicks }
      : {}),
    deduplicated,
    ...options.placement,
  });
}

export async function importOrGenerateMediaTool(ctx: ToolContext, parsed: AddMediaInput) {
  const { editor, request, services, work } = ctx;
  validatePlacementTargets(work, parsed);
  const acquired = await acquireIncomingMedia(ctx, parsed);
  request.throwIfAborted();

  const currentWork = editor.repo.work;
  const ingested = await ingestAcquiredMedia(ctx, currentWork, acquired);
  try {
    request.throwIfAborted();
    if (editor.repo.work !== currentWork) throw new Error('素材归档期间作品已修改，请重试');
    ctx.base.assertCurrent();
    const placementBase = parsed.plan ? work : currentWork;
    const withAsset = ingested.commands.length
      ? ProjectedWorkSchema.parse(editor.domain.apply(placementBase, ingested.commands))
      : placementBase;

    const disabledZooms = new Set<string>();
    const proposal = requestsMediaPlacement(parsed)
      ? buildPlacementProposal(ctx, withAsset, ingested.asset, { parsed, disabledZooms })
      : undefined;

    if (ingested.commands.length) editor.command(ingested.commands);
    services.onMediaIngested?.(ingested.asset);
    const placement = proposal
      ? await proposeMediaPlacement(
          createToolContext({
            editor,
            queue: ctx.queue,
            inspector: ctx.inspector,
            request,
            services,
            base: editor.proposalBase({ plan: parsed.plan }),
          }),
          proposal,
          { disabledZooms },
        )
      : {};
    return formatAddMediaOutput(ctx, parsed, ingested, { media: acquired.media, placement });
  } catch (error) {
    if (
      !editor.repo.work.assets.some((asset) => asset.location.path === ingested.asset.location.path)
    ) {
      ingested.discard?.();
    }
    throw error;
  }
}
