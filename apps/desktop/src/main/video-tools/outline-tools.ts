import type { VideoToolInput } from '@linetest/contracts';
import { cutDuration } from '@linetest/core';
import {
  AssetInventory,
  formatShortCardId,
  clipVariableReferences,
  hasVariableReference,
  resolvePrimitiveObjects,
  resolveTemplateProps,
  VideoToolSchemas,
  originalAudioId,
  type ClipPayload,
} from '@linetest/contracts';
import { sessionCards } from '../card-plans.js';
import { captureEventsForPath } from '../capture-events.js';
import { builtInDirectorSkills } from '../skills-loader.js';
import { readSceneSource } from './scene-source-reader.js';
import { directorAssetPath, type ToolContext } from './tool-context.js';

/** 生成片段当前采用候选的极简内容摘要（不超过 48 字），供大纲一次看全片。 */
function clipOutlinePreview(payload: ClipPayload | undefined): string | undefined {
  if (!payload) return undefined;
  switch (payload.kind) {
    case 'narration': {
      const compact = payload.text.replace(/\s+/g, ' ').trim();
      return compact.length > 48 ? compact.slice(0, 47) + '…' : compact || undefined;
    }
    case 'custom_scene':
      return `${payload.runtime ?? 'svg'}: ${payload.path}`;
    case 'primitive_scene': {
      const kinds = [...new Set(payload.objects.map((o) => o.kind))];
      return kinds.length ? kinds.slice(0, 3).join(', ') : 'empty_primitive_scene';
    }
    case 'media':
      return `${payload.stream}: ${payload.assetId}`;
  }
}

/** 报告采用候选的原声播放状态，不把因播放方式静音的原声误报为可播放。 */
function videoSound(payload: ClipPayload | undefined, isVideo: boolean) {
  if (!isVideo || payload?.kind !== 'media') return {};
  if (!payload.sourceAudio) return { originalAudio: 'none' };
  return { originalAudio: originalAudioId(payload) ? 'on' : 'off' };
}

/** 从当前作品宿主的技能快照按需读取。 */
export function readSkillTool(ctx: ToolContext, input: VideoToolInput<'read_skill'>) {
  const { name, file } = input;
  return { markdown: (ctx.services.skills ?? builtInDirectorSkills()).readSkill(name, file) };
}

/** 返回全片轨道、片段摘要与待审卡数量，供智能体一次看全片。 */
export function getWorkOutlineTool(ctx: ToolContext, input: VideoToolInput<'get_work_outline'>) {
  const { editor, work } = ctx;
  const { includeAssets } = input;
  const { clips } = editor.domain.resolve(work);
  const resolved = new Map(clips.map((c) => [c.clipId, c.range]));
  const videos = new Set(work.assets.filter((a) => a.kind === 'video').map((a) => a.id));
  const references = new Map(work.variables?.map((v) => [v.id, new Set<string>()]));
  if (references.size) {
    for (const track of work.tracks)
      for (const clip of track.clips)
        for (const { id } of clipVariableReferences(clip)) references.get(id)?.add(clip.id);
  }
  const annotations = work.annotations
    .filter(({ status }) => status === 'open')
    .sort((a, b) => a.atTick - b.atTick);
  const cards = sessionCards(editor.reviewSession().messages);
  const pendingCardCount = cards.filter(
    (c) => c.status === 'pending' && !c.undoBlockedReason && !c.planError,
  ).length;
  const planCards = cards.flatMap((card) =>
    card.plan
      ? [
          {
            shortId: formatShortCardId(card.cardId),
            plan: { ...card.plan, dependsOn: card.plan.dependsOn.map(formatShortCardId) },
            status: card.status,
            reason: card.withdrawnReason ?? card.planError,
          },
        ]
      : [],
  );
  return VideoToolSchemas.get_work_outline.output.parse({
    workId: work.metadata.id,
    title: work.metadata.title,
    aspectRatio: work.aspectRatio,
    fps: work.fps,
    totalDurationTicks: clips.reduce((end, clip) => Math.max(end, clip.range.endTick), 0),
    cuts: work.cuts?.map((cut) => ({
      id: cut.id,
      title: cut.title,
      segmentCount: cut.segments.length,
      totalDurationTicks: cutDuration(cut),
      ...(cut.aspectRatio && { aspectRatio: cut.aspectRatio }),
    })),
    visualTheme: work.visualTheme,
    ...(work.audioMix && { audioMix: work.audioMix }),
    pronunciationDict: work.pronunciationDict,
    variables: work.variables?.map((v) => ({ ...v, clipIds: [...(references.get(v.id) ?? [])] })),
    pendingCardCount,
    ...(planCards.length && { planCards }),
    ...(annotations.length > 0 && {
      annotations: annotations.slice(0, 50).map(({ id, atTick, durationTicks, clipId, text }) => ({
        id,
        atTick,
        durationTicks,
        clipId,
        text,
      })),
    }),
    ...(annotations.length > 50 && { annotationsTruncated: true }),
    ...(includeAssets && { inventory: assetInventory(ctx) }),
    tracks: work.tracks.map((t) => ({
      id: t.id,
      kind: t.kind,
      title: t.title,
      clips: t.clips.map((c) => {
        const active = c.takes.find((item) => item.id === c.activeTakeId);
        const preview = clipOutlinePreview(active?.payload);
        return {
          id: c.id,
          title: c.title,
          range: resolved.get(c.id) ?? c.range,
          locked: c.locks.locked,
          ...(active ? { kind: active.payload.kind, activeTakeLabel: active.label } : {}),
          ...(active?.payload.kind === 'media' &&
            videoSound(active.payload, videos.has(active.payload.assetId))),
          takeCount: c.takes.length,
          ...(preview ? { preview } : {}),
        };
      }),
    })),
  });
}

/** 返回已登记素材与跨档脱敏后的配音、插件公开状态。 */
function assetInventory(ctx: ToolContext) {
  const { services, work } = ctx;
  const speechEngine = services.speechEngine?.() ?? {
    provider: 'system',
    label: process.platform === 'darwin' ? 'macOS 系统语音' : '未配置外部配音服务',
    configured: process.platform === 'darwin',
  };
  const speech = services.speechProfiles?.();
  const plugins = services.mediaPlugins?.();
  const folders = services.authorizedFolders?.() ?? [];
  return AssetInventory.output.parse({
    assets: work.assets.map((asset) => {
      const state = services.analysis?.status(asset.id);
      const { location, sourceUrl, ...record } = asset;
      return {
        ...record,
        location: { kind: location.kind, ...directorAssetPath(asset) },
        ...(sourceUrl && /^https?:\/\//i.test(sourceUrl) && { sourceUrl }),
        ...(state && {
          analysis: {
            status: state.status,
            shotCount: state.shotCount,
            transcriptStatus: state.transcriptStatus,
          },
        }),
      };
    }),
    ...(folders.length > 0 && {
      authorizedFolders: folders.map((f) => ({
        id: f.id,
        name: f.name,
        files: f.files,
        ...(f.truncated && { truncated: true }),
      })),
    }),
    speechEngine,
    speechProfiles: speech?.profiles ?? [],
    activeSpeechProfileId: speech?.activeProfileId ?? null,
    mediaSources: plugins?.mediaSources ?? [],
    generativePlugins: plugins?.generativePlugins ?? [],
  });
}

async function inspectSingleClip(
  ctx: ToolContext,
  clipId: string,
  options: {
    includeAllTakes: boolean;
    includeWords: boolean;
    includeSource?: boolean | undefined;
    includeProvenance?: boolean | undefined;
    source?: string | undefined;
  },
) {
  const { editor, request, work } = ctx;
  const { includeAllTakes, includeWords, includeSource, includeProvenance, source } = options;
  const rawClip = work.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  if (!rawClip) throw new Error('片段不存在：' + clipId);
  const activeTakeObj = rawClip.takes.find((t) => t.id === rawClip.activeTakeId);
  const active = activeTakeObj?.payload;
  const asset =
    active?.kind === 'media' ? work.assets.find((a) => a.id === active.assetId) : undefined;
  const clicks =
    asset?.location.kind === 'archived'
      ? (
          await captureEventsForPath(editor.repo.directory, asset.location.path, {
            signal: request,
          })
        ).clicks
      : [];
  const wordCount = active?.kind === 'narration' ? active.words.length : undefined;
  const selected = includeAllTakes || !activeTakeObj ? rawClip.takes : [activeTakeObj];
  const takes = selected.map((take) => {
    const { payload } = take;
    if (!includeWords && payload.kind === 'narration' && payload.words.length)
      return { ...take, payload: { ...payload, words: [] } };
    if (payload.kind === 'custom_scene' && hasVariableReference(payload.props))
      return {
        ...take,
        resolvedProps: resolveTemplateProps(payload.templateId, payload.props, work.variables),
      };
    if (payload.kind === 'primitive_scene' && hasVariableReference(payload.objects))
      return { ...take, resolvedObjects: resolvePrimitiveObjects(payload.objects, work.variables) };
    return take;
  });
  const otherTakes = includeAllTakes
    ? undefined
    : rawClip.takes
        .filter((t) => t.id !== rawClip.activeTakeId)
        .map((t) => ({ id: t.id, label: t.label, kind: t.payload.kind }));
  return {
    clip: { ...rawClip, takes, ...videoSound(active, asset?.kind === 'video') },
    ...(includeProvenance && {
      provenance: editor.repo.index.queryProvenance({ clipId, source }).matches,
    }),
    ...(includeSource &&
      active?.kind === 'custom_scene' && {
        source: { path: active.path, source: readSceneSource(editor.repo.directory, active.path) },
      }),
    clicks,
    ...(otherTakes && otherTakes.length > 0 ? { otherTakes } : {}),
    ...(wordCount !== undefined ? { wordCount } : {}),
  };
}

/** 返回单个或多个片段详情与录屏点击事件，默认省略非采用候选与词表。 */
export async function inspectClipTool(ctx: ToolContext, query: VideoToolInput<'inspect_clip'>) {
  const { editor } = ctx;

  if ('path' in query)
    return { path: query.path, source: readSceneSource(editor.repo.directory, query.path) };
  if (!('clipId' in query) && !('clipIds' in query))
    return editor.repo.index.queryProvenance(query);
  if ('clipIds' in query && query.clipIds) {
    const uniqueIds = [...new Set(query.clipIds)];
    const clips = [];
    for (const id of uniqueIds) clips.push(await inspectSingleClip(ctx, id, query));
    return VideoToolSchemas.inspect_clip.output.parse({ clips });
  }
  if (!query.clipId) return editor.repo.index.queryProvenance(query);
  return VideoToolSchemas.inspect_clip.output.parse(
    await inspectSingleClip(ctx, query.clipId, query),
  );
}
