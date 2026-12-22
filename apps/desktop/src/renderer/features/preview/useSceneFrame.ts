import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import type {
  FrameViewport,
  MediaClicks,
  PreparedWorkScenes,
  ProjectedWork,
} from '@linetest/scene-runtime';
import { useCaptureEvents, useCustomSceneSources } from '../../shared/state';
import {
  collectActiveMediaAssets,
  collectCustomScenePaths,
  composeRenderedFrame,
  evaluateInitialFrame,
  withFallbackMediaSources,
  type FrameEvalResult,
  type RenderedSceneFrame,
} from './hooks/scene-frame-eval';
import { STALE_FRAME_HOLD_MS, useFrameRetention } from './hooks/useFrameRetention';
import { useHtmlLayoutProbes } from './hooks/useHtmlLayoutProbes';
import { useFilmPreview } from './hooks/useFilmPreview';
import { useMediaFrames } from './useMediaFrames';
import { useSurfaceFrames } from './useSurfaceFrames';

export { STALE_FRAME_HOLD_MS };

/** 单帧求值与异步资源汇合钩子的输入参数。 */
export interface UseSceneFrameOptions {
  work: ProjectedWork;
  scene: PreparedWorkScenes | null | undefined;
  playhead: number;
  playing: boolean;
  surfaceScale?: number;
  viewport: FrameViewport;
  report: (e: unknown) => void;
}

function useSceneInputs({
  work,
  scene,
  viewport,
  report,
}: Pick<UseSceneFrameOptions, 'work' | 'scene' | 'viewport' | 'report'>) {
  const prepared = useMemo(
    () => withFallbackMediaSources(scene, work.assets, viewport),
    [scene, work.assets, viewport],
  );
  const assets = useMemo(() => collectActiveMediaAssets(scene, work.assets), [scene, work.assets]);
  const events = useCaptureEvents(assets);
  const clicks: MediaClicks = useMemo(
    () => Object.fromEntries(Array.from(events, ([id, event]) => [id, event.clicks])),
    [events],
  );
  const customScenePaths = useMemo(() => collectCustomScenePaths(scene), [scene]);
  const { sources: customScenes, pending: customScenesPending } = useCustomSceneSources(
    customScenePaths,
    report,
  );
  return { prepared, clicks, customScenes, customScenesPending };
}

interface SamplingLock {
  scene: PreparedWorkScenes | null | undefined;
  frame: number;
}

function useSyncSamplingLock({
  playing,
  busy,
  scene,
  frame,
  sampling,
  setSampling,
}: {
  playing: boolean;
  busy: boolean;
  scene: PreparedWorkScenes | null | undefined;
  frame: number;
  sampling: SamplingLock | undefined;
  setSampling: (next: SamplingLock | undefined) => void;
}) {
  useLayoutEffect(() => {
    // 播放期间先完成在途帧，再直接追到最新播放头。暂停和切换场景立即放弃旧请求。
    if (playing && busy) {
      if (!sampling || sampling.scene !== scene) setSampling({ scene, frame });
      return;
    }
    if (sampling) setSampling(undefined);
  }, [playing, busy, sampling, setSampling, scene, frame]);
}

function extractRendered(result: FrameEvalResult | undefined): RenderedSceneFrame | undefined {
  return result && 'svg' in result ? result : undefined;
}

function extractError(result: FrameEvalResult | undefined): { value: unknown } | undefined {
  return result && 'error' in result ? { value: result.error } : undefined;
}

function formatSceneFrameOutput(
  displayed: RenderedSceneFrame | undefined,
  displayedScene: PreparedWorkScenes | null | undefined,
  failed: boolean,
) {
  return {
    svg: displayed?.svg ?? '',
    canvas: displayed?.canvas,
    scene: displayedScene,
    issues: displayed?.issues ?? [],
    evaluated: displayed?.evaluated,
    failed,
  };
}

function resolveActiveFrame(
  playing: boolean,
  sampling: SamplingLock | undefined,
  scene: PreparedWorkScenes | null | undefined,
  playhead: number,
): number {
  return playing && sampling && sampling.scene === scene ? sampling.frame : playhead;
}

/** 先按作品时钟确定要取的源帧，解码后用素材原始宽高完成布局与质检。 */
export function useSceneFrame({
  work,
  scene,
  playhead,
  playing,
  viewport: v,
  surfaceScale = 1,
  report,
}: UseSceneFrameOptions) {
  // 只锁住确实在等待解码、光栅化或布局测量的帧。坐标镜头和命中缓存的目标镜头直接跟随播放头。
  const [sampling, setSampling] = useState<SamplingLock>();
  const frame = resolveActiveFrame(playing, sampling, scene, playhead);
  const { prepared, clicks, customScenes, customScenesPending } = useSceneInputs({
    work,
    scene,
    viewport: v,
    report,
  });
  const initial = useMemo(
    () =>
      evaluateInitialFrame({
        prepared,
        customScenesPending,
        frame,
        viewport: v,
        clicks,
        customScenes,
      }),
    [prepared, customScenesPending, frame, v, clicks, customScenes],
  );
  const initialEvaluated = initial && 'evaluated' in initial ? initial.evaluated : undefined;
  const { layouts, measuring } = useHtmlLayoutProbes({
    work,
    evaluated: initialEvaluated,
    frame,
    viewport: v,
  });
  const media = useMediaFrames(work, initialEvaluated, report, playing);
  const surface = useSurfaceFrames({
    work,
    evaluated: initialEvaluated,
    customScenes,
    resolutionScale: surfaceScale,
    report,
  });
  const result = useMemo(
    () =>
      composeRenderedFrame({
        canvas: media.canvas,
        prepared,
        initial,
        frame,
        viewport: v,
        clicks,
        customScenes,
        layouts,
        mediaSizes: media.sizes,
        mediaFrames: media.frames,
        surfaceFrames: surface.frames,
      }),
    [prepared, initial, media, surface, frame, v, clicks, customScenes, layouts],
  );
  const evalError = extractError(result);
  useEffect(() => {
    if (evalError) report(evalError.value);
  }, [evalError, report]);

  const preview = useFilmPreview(extractRendered(result), report);
  const busy = media.pending || surface.pending || measuring || preview.waiting;
  const waiting = scene === undefined || customScenesPending || busy;
  const { displayed, displayedScene } = useFrameRetention({
    scene,
    frame,
    waiting,
    rendered: preview.rendered,
  });
  useSyncSamplingLock({ playing, busy, scene, frame, sampling, setSampling });
  return {
    ...formatSceneFrameOutput(displayed, displayedScene, !waiting && !displayed),
    faces: preview.faces,
  };
}
