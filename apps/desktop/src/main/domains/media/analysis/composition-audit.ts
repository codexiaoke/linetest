import {
  COMPOSITION_ISSUES,
  isOverlayTemplateId,
  TICKS_PER_SECOND,
  type AssetUnderstanding,
  type ResolvedTimeline,
  type ShotComposition,
} from '@linetest/contracts';
import { shotCompositionAt, tickToFrameFloor, type ProjectedWork } from '@linetest/core';
import {
  inspectFrameLayout,
  prepareWorkScenes,
  type EvaluatedFrame,
  type MediaSource,
  type PreparedWorkScenes,
} from '@linetest/scene-runtime';
import type { AssetAnalysisService } from './asset-analysis-service.js';
import { parseJpegDimensions } from '../engine/keyframe-extractor.js';
import { readReadyVideoProxy } from '../ingest/proxy-manager.js';

/** 仅使用本作品的已核验镜头缓存，不启动分析。 */
export type CompositionSource = Pick<AssetAnalysisService, 'understanding'>;
type PreparedClip = PreparedWorkScenes['clips'][number];
type Snapshot = ReadonlyMap<string, AssetUnderstanding>;

/** 区分构图遮挡和原有的排版提醒，前者的文案已含绝对帧号。 */
export function isCompositionIssue(kind: string): kind is (typeof COMPOSITION_ISSUES)[number] {
  return COMPOSITION_ISSUES.some((k) => k === kind);
}

/** 按登记指纹固定本轮构图，避免异步准备期间新分析替换同 ID 素材的镜头表。 */
export function compositionSnapshot(work: ProjectedWork, analysis?: CompositionSource) {
  const sources = new Map<string, AssetUnderstanding>();
  if (!analysis) return sources;
  for (const asset of work.assets) {
    if (asset.kind !== 'video') continue;
    const result = analysis.understanding(asset.id);
    if (result?.sha256 === asset.sha256 && result.shots.some((s) => s.composition))
      sources.set(asset.id, result);
  }
  return sources;
}

function collectActiveVisualAssetIds(work: ProjectedWork): Set<string> {
  const active = new Set<string>();
  for (const track of work.tracks) {
    for (const clip of track.clips) {
      const p = clip.takes.find((t) => t.id === clip.activeTakeId)?.payload;
      if (p?.kind === 'media' && p.stream === 'visual') active.add(p.assetId);
    }
  }
  return active;
}

async function resolveAssetMediaSize(
  directory: string,
  asset: ProjectedWork['assets'][number],
  result: AssetUnderstanding,
): Promise<MediaSource | undefined> {
  try {
    const index = readReadyVideoProxy(directory, asset)?.index;
    if (index) return { widthPx: index.sourceWidthPx, heightPx: index.sourceHeightPx };
  } catch {
    // 代理索引可能正在重建，仍可使用该素材自己的关键帧。
  }
  const key = result.keyframes[0];
  if (!key) return undefined;
  // 缓存模块的检测器本身依赖离屏渲染器，延迟到确实需要关键帧时加载。
  const { AssetAnalysisCache } = await import('./asset-analysis-cache.js');
  const jpeg = await new AssetAnalysisCache(directory)
    .frame(result.sha256, key)
    .catch(() => undefined);
  return jpeg ? parseJpegDimensions(jpeg) : undefined;
}

/** 抽检不解码原件。优先用代理索引的原始比例，缺失时只读取已验指纹的首张代表帧。 */
async function compositionMediaSizes(
  work: ProjectedWork,
  directory: string,
  sources: Snapshot,
  signal?: AbortSignal,
) {
  const sizes: Record<string, MediaSource> = Object.create(null);
  if (!work.tracks.some((track) => track.kind === 'overlay' && track.clips.length)) return sizes;
  const active = collectActiveVisualAssetIds(work);
  for (const asset of work.assets) {
    const result = sources.get(asset.id);
    if (!result || !active.has(asset.id)) continue;
    signal?.throwIfAborted();
    const size = await resolveAssetMediaSize(directory, asset, result);
    if (size) sizes[asset.id] = size;
  }
  return sizes;
}

/** `prepareLayoutAudit` 配置选项。 */
export interface PrepareLayoutAuditOptions {
  readonly directory?: string | undefined;
  readonly sources: Snapshot;
  readonly signal?: AbortSignal | undefined;
}

/** 选位、竖屏和预检在相同媒体尺寸下准备画面。离屏抽帧直接使用解码后的实际尺寸。 */
export async function prepareLayoutAudit(
  work: ProjectedWork,
  timeline: ResolvedTimeline,
  options: PrepareLayoutAuditOptions,
) {
  const { directory, sources, signal } = options;
  const mediaSources =
    directory && sources.size ? await compositionMediaSizes(work, directory, sources, signal) : {};
  const prepared = await prepareWorkScenes(work, timeline, { mediaSources });
  return { prepared, audit: compositionAudit(prepared, sources) };
}

/** 每半秒取区间中部的可见帧，避开透明首尾帧。超长片段增大固定步长，限制主进程开销。 */
export function overlaySamples(clip: PreparedClip, fps: PreparedWorkScenes['fps']) {
  const { range, startFrame, endFrame } = clip.timing;
  const frames = new Set<number>();
  if (endFrame <= startFrame) return frames;
  const step = Math.max(TICKS_PER_SECOND / 2, Math.ceil((range.endTick - range.startTick) / 240));
  for (let tick = range.startTick; tick < range.endTick; tick += step) {
    const center = tick + Math.floor(Math.min(step, range.endTick - tick) / 2);
    frames.add(Math.max(startFrame, tickToFrameFloor(center, fps)));
  }
  return frames;
}

/** 同一素材在不同片段的取段、倒放和变速按各自的解析区间映射。 */
export function compositionAudit(prepared: PreparedWorkScenes, sources: Snapshot) {
  const clips = new Map(prepared.clips.map((c) => [c.id, c]));
  const overlays = prepared.clips.filter(
    ({ trackKind, payload: p }) =>
      trackKind === 'overlay' &&
      (p.kind === 'primitive_scene' ||
        (p.kind === 'custom_scene' &&
          (!p.templateId || p.runtime === 'html' || isOverlayTemplateId(p.templateId)))),
  );
  const enabled =
    overlays.length > 0 &&
    prepared.clips.some(
      ({ payload: p }) => p.kind === 'media' && p.stream === 'visual' && sources.has(p.assetId),
    );
  return {
    enabled,
    /** 常规排版最多抽检 24 帧，构图另按每段包装的实际区间取样，避免遗漏片尾。 */
    sampleFrames(regular: ReadonlySet<number>) {
      const frames = new Set(regular);
      if (enabled)
        for (const clip of overlays) {
          for (const frame of overlaySamples(clip, prepared.fps)) frames.add(frame);
        }
      return [...frames].sort((a, b) => a - b);
    },
    inspect(
      frame: EvaluatedFrame,
      options: Pick<
        NonNullable<Parameters<typeof inspectFrameLayout>[1]>,
        'compositionOnly' | 'measure' | 'measureTargets'
      > = {},
    ) {
      if (!enabled && !options.measureTargets)
        return options.compositionOnly ? [] : inspectFrameLayout(frame);
      const shots = new Map<string, ShotComposition>();
      for (const { clipId, media } of frame.layers) {
        if (!media) continue;
        const clip = clips.get(clipId);
        const source = sources.get(media.assetId);
        if (!source || clip?.payload.kind !== 'media') continue;
        // 转场可借用相邻片段的首末帧，与 evalFrame 一样钳位到半开区间内。
        const { range } = clip.timing;
        const tick = Math.max(range.startTick, Math.min(range.endTick - 1, frame.tick));
        const shot = shotCompositionAt(
          range,
          clip.payload,
          tick,
          source,
          prepared.mediaSources[media.assetId]?.fps ?? prepared.fps,
        );
        if (shot) shots.set(clipId, shot);
      }
      return inspectFrameLayout(frame, { clips, shots, ...options });
    },
  };
}
