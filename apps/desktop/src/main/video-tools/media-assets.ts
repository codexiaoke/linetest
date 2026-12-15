import type { VideoToolInput } from '@linetest/contracts';
import { randomUUID } from 'node:crypto';
import {
  MediaBranches,
  ClipSchema,
  createMediaClip,
  EditProposalSchema,
  mediaTrackKind,
  ProjectedWorkSchema,
  type EditProposal,
  type ProposedCommand,
} from '@linetest/contracts';
import type { PluginMedia } from '@linetest/plugin-sdk';
import { ingestAsset, ingestGeneratedMedia } from '../asset-ingest.js';
import { encodeInspectionImage } from '../offscreen-renderer.js';
import { createToolContext, directorAssetPath, type ToolContext } from './tool-context.js';
import { proposeMediaPlacement } from './media-placement.js';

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

export async function importOrGenerateMediaTool(
  ctx: ToolContext,
  parsed: VideoToolInput<'add_media'>,
) {
  const { editor, request, services, work } = ctx;
  const isGenerate = parsed.source === 'generate';
  const isLocal = parsed.source === 'local';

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

  const wantsPlacement = Boolean(
    parsed.clipId ||
    parsed.trackId ||
    parsed.startTick !== undefined ||
    parsed.durationTicks !== undefined ||
    parsed.clipTitle ||
    parsed.takeId ||
    parsed.takeLabel ||
    parsed.summary,
  );

  let media: PluginMedia | undefined;
  let localAbsolutePath: string | undefined;
  if (isLocal) {
    if (!services.resolveAuthorizedFile) {
      throw new Error('当前作品还没有授权素材文件夹，请用户在输入框中添加或拖入素材文件夹。');
    }
    const resolved = services.resolveAuthorizedFile(parsed.folderId, parsed.relativePath);
    localAbsolutePath = resolved.absolutePath;
  } else if (isGenerate) {
    if (!services.generatePluginImage)
      throw new Error(
        '还没有接入图片生成服务，请用户在「设置 → 扩展能力」里启用并配置图片生成插件。',
      );
    media = await services.generatePluginImage(parsed.pluginId, parsed.prompt, request);
  } else {
    if (!services.fetchPluginMedia)
      throw new Error(
        '还没有接入素材源服务，请用户在「设置 → 扩展能力」里启用并配置素材源插件；也可以用 request_from_user（kind: pick_files）请用户从电脑里选素材。',
      );
    media = await services.fetchPluginMedia(parsed.pluginId, parsed.itemId, request);
  }
  request.throwIfAborted();

  const currentWork = editor.repo.work;
  let ingested: {
    asset: (typeof currentWork.assets)[number];
    commands: import('@linetest/contracts').WorkCommand[];
    discard?: (() => void) | undefined;
  };
  if (localAbsolutePath) {
    ingested = await ingestAsset(
      editor.repo.directory,
      currentWork,
      localAbsolutePath,
      { type: 'import_asset', filePath: localAbsolutePath },
      request,
    );
  } else if (media) {
    ingested = await ingestGeneratedMedia(
      editor.repo.directory,
      currentWork,
      media,
      undefined,
      request,
    );
  } else {
    throw new Error('缺少待导入的媒体内容');
  }
  try {
    request.throwIfAborted();
    if (editor.repo.work !== currentWork) throw new Error('素材归档期间作品已修改，请重试');
    ctx.base.assertCurrent();
    const placementBase = parsed.plan ? work : currentWork;
    const withAsset = ingested.commands.length
      ? ProjectedWorkSchema.parse(editor.domain.apply(placementBase, ingested.commands))
      : placementBase;

    const disabledZooms = new Set<string>();
    let proposal: EditProposal | undefined;
    if (wantsPlacement) {
      const defaultTitle = isGenerate ? '生成图片' : '引入素材';
      const defaultSummary = parsed.clipId
        ? isGenerate
          ? '为片段添加生成图片候选'
          : '为片段添加素材候选'
        : isGenerate
          ? '将生成图片加入时间轴'
          : '将素材加入时间轴';
      const commands: ProposedCommand[] = [];
      if (parsed.clipId) {
        const targetTrack = withAsset.tracks.find((t) =>
          t.clips.some((c) => c.id === parsed.clipId),
        );
        if (!targetTrack) throw new Error('找不到目标片段：' + parsed.clipId);
        if (ingested.asset.kind === 'audio' && targetTrack.kind !== 'audio')
          throw new Error('音频素材只能替换音频轨上的片段');
        if (
          ingested.asset.kind !== 'audio' &&
          (targetTrack.kind === 'audio' || targetTrack.kind === 'voice')
        )
          throw new Error('画面素材需要目标画面片段');
        const takeId = parsed.takeId ?? randomUUID();
        const label = parsed.takeLabel ?? parsed.clipTitle ?? defaultTitle;
        const takeDraft = createMediaClip({
          asset: ingested.asset,
          title: label,
          startTick: 0,
          id: randomUUID(),
          takeId,
        }).takes[0];
        if (!takeDraft) throw new Error('无法构建素材候选');
        commands.push(
          { type: 'add_take', clipId: parsed.clipId, take: takeDraft },
          { type: 'switch_take', clipId: parsed.clipId, takeId },
        );
      } else {
        const defaultKind = mediaTrackKind(ingested.asset.kind);
        if (!defaultKind) throw new Error('当前素材类型暂不支持直接入轨：' + ingested.asset.kind);
        const targetTrack = parsed.trackId
          ? withAsset.tracks.find((t) => t.id === parsed.trackId)
          : withAsset.tracks.find((t) => t.kind === defaultKind);
        if (parsed.trackId && !targetTrack) throw new Error('找不到目标轨道：' + parsed.trackId);
        if (targetTrack) {
          if (ingested.asset.kind === 'audio' && targetTrack.kind !== 'audio')
            throw new Error('音频素材只能插入音频轨');
          if (
            ingested.asset.kind !== 'audio' &&
            (targetTrack.kind === 'audio' || targetTrack.kind === 'voice')
          )
            throw new Error('画面素材只能插入画面轨道');
        }
        const startTick =
          parsed.startTick ??
          (targetTrack
            ? editor.domain
                .resolve(withAsset)
                .clips.reduce(
                  (end, clip) =>
                    clip.trackId === targetTrack.id ? Math.max(end, clip.range.endTick) : end,
                  0,
                )
            : 0);
        const title = parsed.clipTitle ?? defaultTitle;
        const takeId = parsed.takeId ?? randomUUID();
        const clip = buildPlacedClip({
          asset: ingested.asset,
          title,
          startTick,
          takeId,
          durationTicks: parsed.durationTicks,
          takeLabel: parsed.takeLabel,
        });
        if (!isGenerate && parsed.autoZoom === false) disabledZooms.add(clip.id);
        if (targetTrack) {
          commands.push({ type: 'add_clip', trackId: targetTrack.id, clip });
        } else {
          const newTrackId = randomUUID();
          commands.push(
            {
              type: 'add_track',
              track: {
                id: newTrackId,
                kind: defaultKind,
                title: defaultKind === 'audio' ? '素材音频' : '素材画面',
              },
            },
            { type: 'add_clip', trackId: newTrackId, clip },
          );
        }
      }
      proposal = EditProposalSchema.parse({
        summary: parsed.summary ?? defaultSummary,
        commands,
      });
      // 先在内存投影验证提案合法性，失败时不污染资产表并回收归档文件。
      editor.domain.propose(withAsset, proposal);
    }

    if (ingested.commands.length) editor.command(ingested.commands);
    services.onMediaIngested?.(ingested.asset);
    const placement = proposal
      ? await proposeMediaPlacement(
          createToolContext(
            editor,
            ctx.queue,
            ctx.inspector,
            request,
            services,
            editor.proposalBase({ plan: parsed.plan }),
          ),
          proposal,
          { disabledZooms },
        )
      : {};
    const deduplicated = ingested.commands.length === 0;
    const location = directorAssetPath(ingested.asset);

    if (isGenerate && media) {
      const fallbackMime = /\.jpe?g$/i.test(media.filename) ? 'image/jpeg' : 'image/png';
      const thumbnail = services.encodeThumbnail
        ? await services.encodeThumbnail(media.bytes, media.filename)
        : await encodeInspectionImage(media.bytes, 640, fallbackMime);
      return MediaBranches.generate.output.parse({
        assetId: ingested.asset.id,
        ...location,
        deduplicated,
        thumbnail,
        ...placement,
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
      ...placement,
    });
  } catch (error) {
    if (
      !editor.repo.work.assets.some((asset) => asset.location.path === ingested.asset.location.path)
    ) {
      ingested.discard?.();
    }
    throw error;
  }
}
