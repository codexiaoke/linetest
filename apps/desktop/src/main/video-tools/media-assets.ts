import { randomUUID } from 'node:crypto';
import {
  ClipSchema,
  createMediaClip,
  EditProposalSchema,
  mediaTrackKind,
  VideoToolSchemas,
  WorkDocumentSchema,
  type EditProposal,
  type ProposedCommand,
  type VideoToolInput,
} from '@linetest/contracts';
import type { PluginMedia } from '@linetest/plugin-sdk';
import { ingestGeneratedMedia } from '../asset-ingest.js';
import { encodeInspectionImage } from '../offscreen-renderer.js';
import type { ToolContext } from './tool-context.js';

/** 经插件拉取或生成媒体，统一归档登记后按需生成入轨修改卡。 */
export async function importOrGenerateMediaTool(
  ctx: ToolContext,
  input: unknown,
  name: 'import_media_asset' | 'generate_image_asset',
) {
  const { editor, request, services, work } = ctx;
  const isGenerate = name === 'generate_image_asset';
  const parsed = isGenerate
    ? VideoToolSchemas.generate_image_asset.input.parse(input)
    : VideoToolSchemas.import_media_asset.input.parse(input);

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

  let media: PluginMedia;
  if (isGenerate) {
    if (!services.generatePluginImage)
      throw new Error('尚未接入图片生成服务，请在「设置 → 扩展插件」中启用并配置');
    const genInput = parsed as VideoToolInput<'generate_image_asset'>;
    media = await services.generatePluginImage(genInput.pluginId, genInput.prompt, request);
  } else {
    if (!services.fetchPluginMedia)
      throw new Error('尚未接入素材源拉取服务，请在「设置 → 扩展插件」中启用并配置');
    const impInput = parsed as VideoToolInput<'import_media_asset'>;
    media = await services.fetchPluginMedia(impInput.pluginId, impInput.itemId, request);
  }
  request.throwIfAborted();

  const currentWork = editor.repo.work;
  const ingested = await ingestGeneratedMedia(editor.repo.directory, currentWork, media);
  try {
    request.throwIfAborted();
    if (editor.repo.work !== currentWork) throw new Error('素材归档期间作品已修改，请重试');
    const withAsset = ingested.commands.length
      ? WorkDocumentSchema.parse(editor.domain.apply(currentWork, ingested.commands))
      : currentWork;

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
        const takeDraft = createMediaClip(ingested.asset, label, 0, randomUUID(), takeId).takes[0];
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
        const rawClip = createMediaClip(ingested.asset, title, startTick, randomUUID(), takeId);
        const clip =
          parsed.durationTicks !== undefined || parsed.takeLabel
            ? ClipSchema.parse({
                ...rawClip,
                range:
                  parsed.durationTicks !== undefined
                    ? { startTick, endTick: startTick + parsed.durationTicks }
                    : rawClip.range,
                takes: rawClip.takes.map((item, idx) =>
                  idx === 0 && parsed.takeLabel ? { ...item, label: parsed.takeLabel } : item,
                ),
              })
            : rawClip;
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
    const card = proposal ? editor.propose(proposal) : undefined;
    const deduplicated = ingested.commands.length === 0;
    const archivedPath = ingested.asset.location.path;

    if (isGenerate) {
      const fallbackMime = /\.jpe?g$/i.test(media.filename) ? 'image/jpeg' : 'image/png';
      const thumbnail = services.encodeThumbnail
        ? await services.encodeThumbnail(media.bytes, media.filename)
        : await encodeInspectionImage(media.bytes, 640, fallbackMime);
      return VideoToolSchemas.generate_image_asset.output.parse({
        assetId: ingested.asset.id,
        path: archivedPath,
        deduplicated,
        thumbnail,
        ...(card ? { card } : {}),
      });
    }
    return VideoToolSchemas.import_media_asset.output.parse({
      assetId: ingested.asset.id,
      kind: ingested.asset.kind,
      path: archivedPath,
      ...(ingested.asset.durationTicks !== undefined
        ? { durationTicks: ingested.asset.durationTicks }
        : {}),
      deduplicated,
      ...(card ? { card } : {}),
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
