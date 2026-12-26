import type {
  AssetRecord,
  Clip,
  ClipPayload,
  Take,
  TickRange,
  VideoToolInput,
  WorkDocument,
} from '@linetest/contracts';
import {
  FILM_FONTS,
  UNCONFIGURED_SPEECH_ENGINE,
  clipVariableReferences,
  formatShortCardId,
  hasVariableReference,
  originalAudioId,
  resolvePrimitiveObjects,
  resolveTemplateProps,
} from '@linetest/contracts';
import { cutDuration, ticksToSec } from '@linetest/core';
import { captureEventsForPath } from '../../../domains/capture/index.js';
import { referenceFolder, sessionCards } from '../../../domains/work/index.js';
import { directorAssetLocalPath } from '../asset-local-path.js';
import { directorAssetPath, type ToolContext } from '../tool-context.js';
import { collectCourseUsedBgm } from './course-bgm.js';
import { outlineMusic } from './music-beats.js';
import { inspectedClip, readSceneSource } from './scene-source-reader.js';
import { buildSpeechEngineHint } from './speech-hints.js';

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

function collectVariableClipMap(work: WorkDocument): Map<string, Set<string>> {
  const references = new Map(work.variables?.map((v) => [v.id, new Set<string>()]));
  if (!references.size) return references;
  for (const clip of work.tracks.flatMap((t) => t.clips)) {
    for (const { id } of clipVariableReferences(clip)) references.get(id)?.add(clip.id);
  }
  return references;
}

/** 时长从刻度差独立换算，避免用两次舍入后的端点相减。 */
function clipTiming(range: TickRange) {
  return {
    range,
    startSeconds: ticksToSec(range.startTick),
    endSeconds: ticksToSec(range.endTick),
    durationSeconds: ticksToSec(range.endTick - range.startTick),
  };
}

function summarizeOutlineTracks(
  work: WorkDocument,
  resolved: ReadonlyMap<string, TickRange>,
  videos: ReadonlySet<string>,
) {
  return work.tracks.map((t) => ({
    id: t.id,
    kind: t.kind,
    title: t.title,
    clips: t.clips.map((c) => {
      const active = c.takes.find((item) => item.id === c.activeTakeId);
      const preview = clipOutlinePreview(active?.payload);
      return {
        id: c.id,
        title: c.title,
        ...clipTiming(resolved.get(c.id) ?? c.range),
        locked: c.locks.locked,
        ...(active ? { kind: active.payload.kind, activeTakeLabel: active.label } : {}),
        ...(active?.payload.kind === 'media' &&
          videoSound(active.payload, videos.has(active.payload.assetId))),
        takeCount: c.takes.length,
        ...(preview ? { preview } : {}),
      };
    }),
  }));
}

function summarizePlanCards(cards: ReturnType<typeof sessionCards>) {
  return cards.flatMap((card) =>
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
}

/** 返回全片轨道、片段摘要与待审卡数量，供智能体一次看全片。 */
export async function getWorkOutlineTool(ctx: ToolContext, input: VideoToolInput<'inspect_work'>) {
  const { editor, work } = ctx;
  const { clips } = editor.domain.resolve(work);
  const resolved = new Map(clips.map((c) => [c.clipId, c.range]));
  const videos = new Set(work.assets.filter((a) => a.kind === 'video').map((a) => a.id));
  const references = collectVariableClipMap(work);
  const annotations = work.annotations
    .filter(({ status }) => status === 'open')
    .sort((a, b) => a.atTick - b.atTick);
  const cards = sessionCards(editor.reviewSession().messages);
  const pendingCardCount = cards.filter(
    (c) => c.status === 'pending' && !c.undoBlockedReason && !c.planError,
  ).length;
  const planCards = summarizePlanCards(cards);
  const totalDurationTicks = clips.reduce((end, clip) => Math.max(end, clip.range.endTick), 0);
  const courseUsedBgm = collectCourseUsedBgm(editor.repo.directory);
  return {
    workId: work.metadata.id,
    title: work.metadata.title,
    titleSource: work.metadata.titleSource ?? 'user',
    aspectRatio: work.aspectRatio,
    fps: work.fps,
    totalDurationTicks,
    totalDurationSec: ticksToSec(totalDurationTicks),
    cuts: work.cuts?.map((cut) => ({
      id: cut.id,
      title: cut.title,
      segmentCount: cut.segments.length,
      totalDurationTicks: cutDuration(cut),
      ...(cut.aspectRatio && { aspectRatio: cut.aspectRatio }),
    })),
    visualTheme: work.visualTheme,
    fonts: FILM_FONTS,
    ...(work.templateContext && { templateContext: work.templateContext }),
    ...(work.audioMix && { audioMix: work.audioMix }),
    ...(await outlineMusic(ctx, resolved, input)),
    ...(courseUsedBgm.length > 0 && { courseUsedBgm }),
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
    ...(input.includeAssets && {
      referenceFolder: referenceFolder(editor.repo.directory, true),
      inventory: assetInventory(ctx),
    }),
    tracks: summarizeOutlineTracks(work, resolved, videos),
  };
}

function summarizeInventoryAsset(ctx: ToolContext, asset: AssetRecord) {
  const state = ctx.services.analysis?.status(asset.id);
  const data = ctx.services.analysis?.understanding(asset.id);
  const duration = data?.durationTicks ?? asset.durationTicks;
  const localPath = directorAssetLocalPath(ctx, asset);
  const { location, sourceUrl, ...record } = asset;
  return {
    ...record,
    ...(duration !== undefined && { durationSec: ticksToSec(duration) }),
    imageSize: data?.imageSize,
    visualNote: data?.visualNote,
    location: { kind: location.kind, ...directorAssetPath(asset) },
    ...(localPath ? { localPath } : {}),
    ...(sourceUrl && /^https?:\/\//i.test(sourceUrl) && { sourceUrl }),
    ...(state && {
      analysis: {
        status: state.status,
        shotCount: state.shotCount,
        transcriptStatus: state.transcriptStatus,
      },
    }),
  };
}

function summarizeAuthorizedFolders(ctx: ToolContext) {
  const folders = ctx.services.authorizedFolders?.() ?? [];
  if (!folders.length) return {};
  return {
    authorizedFolders: folders.map((f) => ({
      id: f.id,
      name: f.name,
      ...(ctx.services.exposeLocalPaths ? { path: f.path } : {}),
      files: f.files,
      ...(f.truncated && { truncated: true }),
    })),
  };
}

/** 返回已登记素材与跨档脱敏后的配音、插件公开状态。 */
function assetInventory(ctx: ToolContext) {
  const { services, work } = ctx;
  const { profiles = [], activeProfileId = null } = services.speechProfiles?.() ?? {};
  const baseEngine = services.speechEngine?.() ?? UNCONFIGURED_SPEECH_ENGINE;
  const available = profiles.filter((p) => p.enabled && p.configured);
  const activeProfile = available.find((p) => p.id === activeProfileId) ?? available[0];
  const hint = buildSpeechEngineHint(baseEngine, activeProfile);
  const plugins = services.mediaPlugins?.();
  return {
    assets: work.assets.map((asset) => summarizeInventoryAsset(ctx, asset)),
    ...summarizeAuthorizedFolders(ctx),
    speechEngine: hint ? { ...baseEngine, hint } : baseEngine,
    speechProfiles: profiles,
    activeSpeechProfileId: activeProfileId,
    mediaSources: plugins?.mediaSources ?? [],
    generativePlugins: plugins?.generativePlugins ?? [],
  };
}

function formatInspectedTake(take: Take, work: WorkDocument, includeWords: boolean) {
  const { payload } = take;
  if (!includeWords && payload.kind === 'narration' && payload.words.length) {
    return { ...take, payload: { ...payload, words: [] } };
  }
  if (payload.kind === 'custom_scene' && hasVariableReference(payload.props)) {
    return {
      ...take,
      resolvedProps: resolveTemplateProps(payload.templateId, payload.props, work.variables),
    };
  }
  if (payload.kind === 'primitive_scene' && hasVariableReference(payload.objects)) {
    return { ...take, resolvedObjects: resolvePrimitiveObjects(payload.objects, work.variables) };
  }
  return take;
}

function formatOtherTakes(rawClip: Clip, includeAllTakes: boolean) {
  if (includeAllTakes) return undefined;
  const others = rawClip.takes
    .filter((t) => t.id !== rawClip.activeTakeId)
    .map((t) => ({ id: t.id, label: t.label, kind: t.payload.kind }));
  return others.length > 0 ? others : undefined;
}

async function resolveClipClicks(ctx: ToolContext, asset: AssetRecord | undefined) {
  if (asset?.location.kind !== 'archived') return [];
  const events = await captureEventsForPath(ctx.editor.repo.directory, asset.location.path, {
    signal: ctx.request,
  });
  return events.clicks;
}

function clipOptionalDetails(
  ctx: ToolContext,
  clipId: string,
  active: ClipPayload | undefined,
  options: {
    includeSource?: boolean | undefined;
    includeProvenance?: boolean | undefined;
    source?: string | undefined;
  },
) {
  const sourceInfo =
    options.includeSource && active?.kind === 'custom_scene'
      ? { path: active.path, source: readSceneSource(ctx.editor.repo.directory, active.path) }
      : undefined;
  return {
    ...(options.includeProvenance && {
      provenance: ctx.editor.repo.index.queryProvenance({ clipId, source: options.source }).matches,
    }),
    ...(sourceInfo ? { source: sourceInfo } : {}),
    ...(active?.kind === 'narration' ? { wordCount: active.words.length } : {}),
  };
}

/** 逐词和源码按需展开，未选中的候选默认仅保留可用于回退的标识。 */
export async function inspectSingleClip(
  ctx: ToolContext,
  clipId: string,
  options: VideoToolInput<'inspect_work'>,
) {
  const { work } = ctx;
  const { rawClip, activeTakeObj } = inspectedClip(ctx, clipId);
  const active = activeTakeObj?.payload;
  const asset =
    active?.kind === 'media' ? work.assets.find((a) => a.id === active.assetId) : undefined;
  const clicks = await resolveClipClicks(ctx, asset);
  const selected = options.includeAllTakes || !activeTakeObj ? rawClip.takes : [activeTakeObj];
  const takes = selected.map((take) => formatInspectedTake(take, work, !!options.includeWords));
  const otherTakes = formatOtherTakes(rawClip, !!options.includeAllTakes);
  return {
    clip: {
      ...rawClip,
      ...clipTiming(rawClip.range),
      takes,
      ...videoSound(active, asset?.kind === 'video'),
    },
    ...clipOptionalDetails(ctx, clipId, active, options),
    clicks,
    ...(otherTakes ? { otherTakes } : {}),
  };
}
