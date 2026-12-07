import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  evalFrame,
  inspectFrameLayout,
  renderFrameToHtml,
  type FrameViewport,
  type PreparedWorkScenes,
  type ProjectedWork,
  type MediaSource,
  type MediaClicks,
} from '@linetest/scene-runtime';
import type { Transform } from '@linetest/contracts';
import { useCaptureEvents, useCustomSceneSources } from '../../shared/state';
import { useMediaFrames } from './useMediaFrames';
import { useSurfaceFrames } from './useSurfaceFrames';

/** 先按作品时钟确定要取的源帧，解码后用素材原始宽高完成布局与质检。 */
export function useSceneFrame(
  work: ProjectedWork,
  scene: PreparedWorkScenes | null | undefined,
  playhead: number,
  playing: boolean,
  v: FrameViewport,
  draft: Transform | null,
  clipId: string | undefined,
  report: (e: unknown) => void,
) {
  const [sampleFrame, setSampleFrame] = useState(playhead);
  const hasAsyncFrame = useMemo(
    () =>
      scene?.clips.some(
        (c) =>
          (c.payload.kind === 'media' && c.payload.assetKind === 'video') ||
          (c.payload.kind === 'custom_scene' &&
            (c.payload.runtime === 'canvas2d' || c.payload.runtime === 'three')),
      ),
    [scene],
  );
  const sampling = playing && hasAsyncFrame;
  const frame = sampling ? sampleFrame : playhead;
  const prepared = useMemo(() => {
    if (!scene) return;
    const mediaSources: Record<string, MediaSource> = Object.assign(
      Object.create(null),
      scene.mediaSources,
    );
    for (const asset of work.assets)
      if (asset.durationTicks !== undefined && !mediaSources[asset.id])
        mediaSources[asset.id] = {
          widthPx: v.widthPx,
          heightPx: v.heightPx,
          durationTicks: asset.durationTicks,
        };
    const clips =
      !draft || !clipId
        ? scene.clips
        : scene.clips.map((c) => {
            if (c.id !== clipId) return c;
            return v.aspectRatio === '9:16'
              ? { ...c, aspectOverrides: { ...c.aspectOverrides, '9:16': draft } }
              : { ...c, transform: draft };
          });
    return { ...scene, clips, mediaSources };
  }, [scene, work.assets, v, draft, clipId]);
  const assets = useMemo(() => {
    const active = new Set(
      scene?.clips.flatMap(({ payload }) => (payload.kind === 'media' ? [payload.assetId] : [])),
    );
    return work.assets.filter((asset) => active.has(asset.id));
  }, [scene, work.assets]);
  const events = useCaptureEvents(assets);
  const clicks: MediaClicks = useMemo(
    () => Object.fromEntries(Array.from(events, ([id, event]) => [id, event.clicks])),
    [events],
  );
  const customScenePaths = useMemo(() => {
    const paths = new Set<string>();
    for (const clip of scene?.clips ?? []) {
      if (clip.payload.kind === 'custom_scene') paths.add(clip.payload.path);
    }
    return [...paths].sort();
  }, [scene]);
  const { sources: customScenes, pending: customScenesPending } = useCustomSceneSources(
    customScenePaths,
    report,
  );
  const initial = useMemo(() => {
    if (!prepared || customScenesPending) return;
    try {
      return { evaluated: evalFrame(prepared, frame, v, clicks, customScenes) };
    } catch (error) {
      return { error };
    }
  }, [prepared, customScenesPending, frame, v, clicks, customScenes]);
  const media = useMediaFrames(work, initial?.evaluated, report);
  const surface = useSurfaceFrames(work, initial?.evaluated, customScenes, playing, report);
  const result = useMemo(() => {
    if (!prepared || !initial?.evaluated) return initial;
    try {
      const sources = Object.fromEntries(
        Object.entries(media.sizes).map(([id, size]) => [
          id,
          { ...prepared.mediaSources[id], ...size },
        ]),
      );
      const evaluated = Object.keys(sources).length
        ? evalFrame(
            { ...prepared, mediaSources: { ...prepared.mediaSources, ...sources } },
            frame,
            v,
            clicks,
            customScenes,
          )
        : initial.evaluated;
      return {
        evaluated,
        svg: renderFrameToHtml(evaluated, media.frames, surface.frames),
        issues: inspectFrameLayout(evaluated),
      };
    } catch (error) {
      return { error };
    }
  }, [prepared, initial, media, surface, frame, v, clicks, customScenes]);
  useEffect(() => {
    if (result && 'error' in result) report(result.error);
  }, [result, report]);
  // 视频 seek、自定义源码或 Canvas 2D / Three.js 首帧渲染期间保留同一场景最后一张完整画面，避免闪空或黑屏。
  const waiting = media.pending || customScenesPending || surface.pending;
  const rendered = result && 'svg' in result ? result : undefined;
  const previous = useRef<
    { scene: typeof scene; rendered: NonNullable<typeof rendered> } | undefined
  >(undefined);
  useLayoutEffect(() => {
    if (!waiting) previous.current = rendered ? { scene, rendered } : undefined;
    // 解码或 3D 渲染慢于时间轴时先完成在途帧，再取最新播放头。手动跳帧则立即取消旧取帧。
    if (hasAsyncFrame && (!sampling || (!media.pending && !surface.pending)))
      setSampleFrame(playhead);
  }, [waiting, media.pending, surface.pending, scene, rendered, hasAsyncFrame, sampling, playhead]);
  const last = previous.current;
  // 新场景首帧等待真实媒体与自定义画面均就绪后再切换 iframe 的 key，避免先挂载占位文档导致漏绘。
  const displayed = waiting ? last?.rendered : rendered;
  return {
    svg: displayed?.svg ?? '',
    scene: waiting ? last?.scene : scene,
    issues: displayed?.issues ?? [],
    evaluated: displayed?.evaluated,
    failed: Boolean(result && 'error' in result),
  };
}
