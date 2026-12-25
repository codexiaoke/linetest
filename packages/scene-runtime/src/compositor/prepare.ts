import { newsProductOverlayLayout } from './news-product-layout.js';
import {
  isNewsProductOverlayId,
  resolvePrimitiveObjects,
  resolveTemplateProps,
  type WorkDocument,
  type ClipPayload,
  type HtmlLayout,
  type AnchorSpec,
  type AssetRecord,
  type TrackKind,
} from '@linetest/contracts';
import type {
  PrepareOptions,
  PreparedClip,
  PreparedWorkScenes,
  ProjectedWork,
  SceneClip,
  SceneTimeline,
} from '../core/frame-types.js';
import { prepareAnnotation, prepareObject } from '../primitives/prepare-primitives.js';
import { paginateSubtitle } from '../subtitles/subtitle-pagination.js';

function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
type Entry = {
  clip: SceneClip;
  trackKind: TrackKind;
  timing: SceneTimeline['clips'][number];
  payload: ClipPayload;
};
function entriesFor(work: WorkDocument, timeline: SceneTimeline): Entry[] {
  const times = new Map(timeline.clips.map((c) => [c.clipId, c]));
  return work.tracks.flatMap((track) =>
    track.clips.flatMap((clip) => {
      const timing = times.get(clip.id);
      const take = clip.takes.find((t) => t.id === clip.activeTakeId);
      if (!timing || !take || track.id !== timing.trackId) return [];
      return [{ clip, trackKind: track.kind, timing, payload: take.payload }];
    }),
  );
}
function resolveAnchor(anchor: AnchorSpec, entries: Map<string, Entry>): number | undefined {
  const entry = entries.get(anchor.targetClipId);
  if (!entry) return;
  const cue = entry.clip.cues.find((c) => c.id === anchor.cueId)?.atTick;
  const word =
    entry.payload.kind === 'narration'
      ? entry.payload.words.find((w) => w.id === anchor.cueId)?.startTick
      : undefined;
  const localTick = cue ?? word;
  if (localTick !== undefined) return entry.timing.range.startTick + localTick + anchor.offsetTicks;
}

function prepareNarrationPages(
  payload: Extract<ClipPayload, { kind: 'narration' }>,
  range: SceneTimeline['clips'][number]['range'],
) {
  const shared = {
    text: payload.text,
    secondaryText: payload.secondaryText,
    words: payload.words,
    startTick: range.startTick,
    endTick: range.endTick,
  };
  return {
    '16:9': paginateSubtitle({ ...shared, aspectRatio: '16:9' }),
    '9:16': paginateSubtitle({ ...shared, aspectRatio: '9:16' }),
  };
}

async function prepareClip(
  entry: Entry,
  byId: Map<string, Entry>,
  work: WorkDocument,
  assetKinds: ReadonlyMap<string, AssetRecord['kind']>,
): Promise<PreparedClip> {
  const { clip, timing, trackKind, payload } = entry;
  const start = timing.range.startTick;
  const effects = clip.effects.flatMap((effect) => {
    const origin = effect.anchor ? resolveAnchor(effect.anchor, byId) : start;
    if (origin === undefined) return [];
    return [
      {
        effect,
        startTick: origin + effect.range.startTick,
        endTick: origin + effect.range.endTick,
        paths: effect.kind === 'annotation' ? prepareAnnotation(effect) : [],
      },
    ];
  });
  const base = {
    id: clip.id,
    title: clip.title,
    cues: clip.cues,
    trackId: timing.trackId,
    trackKind,
    timing,
    ...(clip.transform ? { transform: clip.transform } : {}),
    aspectOverrides: clip.aspectOverrides,
    effects,
  };
  if (payload.kind === 'media') {
    const assetKind = assetKinds.get(payload.assetId);
    if (!assetKind) throw new Error('媒体候选引用了未登记素材');
    return { ...base, payload: { ...payload, assetKind } };
  }
  if (payload.kind === 'narration') {
    // 准备阶段同时固化横竖画幅的字幕分屏表，抽帧阶段只按帧刻度纯查表。
    return {
      ...base,
      payload: { ...payload, pages: prepareNarrationPages(payload, timing.range) },
    };
  }
  // 只在准备时从同一份隔离快照求值。价格宽度、引语行数、标注锚点也依赖当前数据。
  if (payload.kind === 'custom_scene') {
    const props = resolveTemplateProps(payload.templateId, payload.props, work.variables);
    if (
      payload.templateId &&
      isNewsProductOverlayId(payload.templateId) &&
      (props !== payload.props || typeof props.placement === 'string')
    )
      props.preparedLayouts = newsProductOverlayLayout(payload.templateId, props);
    return { ...base, payload: { ...payload, props } };
  }
  const objects = resolvePrimitiveObjects(payload.objects, work.variables);
  const actions = payload.actions
    .flatMap((action) => {
      const startTick =
        'atTick' in action.timing
          ? start + action.timing.atTick
          : resolveAnchor(action.timing.anchor, byId);
      return startTick === undefined ? [] : [{ action, startTick }];
    })
    .sort((a, b) => a.startTick - b.startTick);
  return {
    ...base,
    payload: {
      kind: payload.kind,
      actions,
      objects: await Promise.all(objects.map((obj) => prepareObject(obj, work.visualTheme))),
    },
  };
}

/** 复制输入后只准备采用的候选，将昂贵的排版、语法配对和笔画固化为可序列化快照。
 * 已解析时间轴中的片段才参与抽帧。找不到挂靠目标的动作或特效不会误在片头触发。
 * 相同输入和准备格式版本可直接复用宿主保存的可信缓存，函数不负责读写磁盘。
 */
export async function prepareWorkScenes(
  work: ProjectedWork,
  timeline: SceneTimeline,
  options: PrepareOptions = {},
): Promise<PreparedWorkScenes> {
  const request = {
    version: 5 as const,
    work,
    timeline,
    mediaSources: options.mediaSources ?? {},
    ...(options.audioEnvelope ? { audioEnvelope: options.audioEnvelope } : {}),
  };
  const json = JSON.stringify(request);
  const bytes = new TextEncoder().encode(json);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const cacheKey = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join(
    '',
  );
  if (options.cache?.version === request.version && options.cache.cacheKey === cacheKey)
    return freeze(options.cache);
  // 此处解析的是上面从已校验的契约输入生成的 JSON；同时隔离调用方引用和未设值的可选字段。
  const input: Omit<typeof request, 'work'> & { work: WorkDocument } = JSON.parse(json);
  for (const source of Object.values(input.mediaSources)) {
    if (
      ![
        source.widthPx,
        source.heightPx,
        source.durationTicks,
        source.fps?.numerator,
        source.fps?.denominator,
      ].every((n) => n === undefined || (Number.isSafeInteger(n) && n > 0))
    )
      throw new RangeError('素材尺寸、时长和帧率分子分母必须是正整数');
  }
  const entries = entriesFor(input.work, input.timeline);
  const unresolved = new Set(input.timeline.unresolved.map((c) => c.clipId));
  const byId = new Map(
    entries.filter((e) => !unresolved.has(e.clip.id)).map((e) => [e.clip.id, e]),
  );
  const assetKinds = new Map(input.work.assets.map((a) => [a.id, a.kind]));
  const clips = await Promise.all(
    entries.map((entry) => prepareClip(entry, byId, input.work, assetKinds)),
  );
  return freeze({
    version: input.version,
    cacheKey,
    fps: input.work.fps,
    theme: input.work.visualTheme,
    aspectRatio: input.work.aspectRatio,
    clips,
    transitions: input.work.transitions,
    mediaSources: input.mediaSources,
    ...(input.audioEnvelope ? { audioEnvelope: input.audioEnvelope } : {}),
  });
}

/** 将当前帧所需的离屏几何固化到临时快照，不覆盖跨帧共享的准备结果。 */
export function bindHtmlLayouts(
  prepared: PreparedWorkScenes,
  frameIndex: number,
  entries: readonly (readonly [string, HtmlLayout | null])[],
): PreparedWorkScenes {
  if (!entries.length) return prepared;
  return Object.freeze({
    ...prepared,
    htmlLayouts: freeze({ frameIndex, byClip: Object.fromEntries(entries) }),
  });
}
