import type { HtmlLayout } from '@linetest/contracts';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  bindHtmlLayouts,
  composeFrame,
  evalFrame,
  inspectFrameLayout,
  renderFrameToHtml,
  type FrameViewport,
  type PreparedWorkScenes,
  type ProjectedWork,
  type MediaSource,
  type MediaClicks,
} from '@linetest/scene-runtime';
import { SceneBridgeContext, useCaptureEvents, useCustomSceneSources } from '../../shared/state';
import { useMediaFrames } from './useMediaFrames';
import { useSurfaceFrames } from './useSurfaceFrames';

/**
 * 等待新帧解码/渲染期间继续保留上一张完整画面的最长时间上限（毫秒），按单个取帧请求计时。
 * 取值依据：
 * - 真机实测长 GOP 原件正常 seek 的 p95 约 155 ms；
 * - 535 MB 大文件冷启动首帧约 500 ms；
 * 1,000 ms 足以覆盖正常 seek 与大文件首帧；连续拖动时随请求帧变化重置计时以持续保留上一张完整画面，
 * 仅当单个取帧请求挂起超过上限（如 403 空正文导致等待 10 s seek 超时）时切到占位，避免长时间滞留时间不匹配的旧帧。
 * 仅用于工作台 UI 预览显示，严禁进入 scene-runtime 或成片导出路径。
 */
export const STALE_FRAME_HOLD_MS = 1_000;

/** 先按作品时钟确定要取的源帧，解码后用素材原始宽高完成布局与质检。 */
export function useSceneFrame(
  work: ProjectedWork,
  scene: PreparedWorkScenes | null | undefined,
  playhead: number,
  playing: boolean,
  v: FrameViewport,
  report: (e: unknown) => void,
) {
  // 只锁住确实在等待解码、光栅化或布局测量的帧。坐标镜头和命中缓存的目标镜头直接跟随播放头。
  const [sampling, setSampling] = useState<{ scene: typeof scene; frame: number }>();
  const frame = playing && sampling && sampling.scene === scene ? sampling.frame : playhead;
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
    return { ...scene, mediaSources };
  }, [scene, work.assets, v]);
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
  const bridge = useContext(SceneBridgeContext);
  const probes = useMemo(
    () =>
      initial?.evaluated?.layers.flatMap(({ clipId, htmlProbe }) => {
        if (!htmlProbe?.required) return [];
        // 对比窗的 work 已指向该窗候选，不能用作品默认采用的版本代测。
        const takeId = work.tracks
          .flatMap((t) => t.clips)
          .find((c) => c.id === clipId)?.activeTakeId;
        if (!takeId) return [];
        const scope = JSON.stringify([clipId, takeId, v.aspectRatio, v.widthPx, v.heightPx]);
        const input = htmlProbe.svg + JSON.stringify(htmlProbe.scrolls);
        return [{ clipId, takeId, scope, input, key: scope + input }];
      }) ?? [],
    [initial, work, v],
  );
  const [measured, setMeasured] = useState<{
    bridge: typeof bridge;
    entries: ReadonlyMap<string, readonly [string, HtmlLayout | null]>;
  }>();
  // 每个片段按自己的净化布局命中。叠加层加入、移除或变化时，不必为未变的图层重新算摘要。
  const cached = measured?.bridge === bridge ? measured?.entries : undefined;
  const layouts = useMemo(() => {
    if (!probes.length || !cached) return;
    const entries = [];
    for (const { key } of probes) {
      const hit = cached.get(key);
      if (!hit) return;
      entries.push(hit);
    }
    return entries;
  }, [probes, cached]);
  const measuring = Boolean(probes.length && !layouts);
  useEffect(() => {
    if (!measuring) return;
    let active = true;
    void Promise.all(
      probes.map(async ({ clipId, takeId, scope, input, key }) => {
        const hit = cached?.get(key);
        if (hit) return [key, hit] as const;
        try {
          const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
          const digest = Array.from(new Uint8Array(hash), (b) =>
            b.toString(16).padStart(2, '0'),
          ).join('');
          if (!active || !bridge) return [key, [clipId, null]] as const;
          const layout = await bridge.readHtmlLayout(scope + digest, {
            clipId,
            takeId,
            frameIndex: frame,
            digest,
          });
          return [key, [clipId, layout]] as const;
        } catch {
          // 摘要计算或桥接失败时按测量不可用处理，避免一直保留上一帧。
          return [key, [clipId, null]] as const;
        }
      }),
    ).then((entries) => {
      if (active) setMeasured({ bridge, entries: new Map(entries) });
    });
    return () => {
      active = false;
    };
  }, [bridge, probes, measuring, frame, cached]);
  const media = useMediaFrames(work, initial?.evaluated, report);
  const surface = useSurfaceFrames(work, initial?.evaluated, customScenes, playing, report);
  const result = useMemo(() => {
    if (!prepared || !initial?.evaluated) return initial;
    try {
      const evaluated = initial.evaluated;
      const hasHtml = evaluated.layers.some((layer) => layer.htmlProbe);
      // 无需补充几何或素材尺寸时直接复用纯帧，避免再执行一遍作者代码和 HTML 净化。
      // 与导出一样只归零 SVG 命名空间的时间，静止讲解段不再逐帧导航，引用仍用真实帧号。
      if (hasHtml && !layouts && !evaluated.layers.some((layer) => layer.media || layer.surface)) {
        return {
          evaluated,
          svg: renderFrameToHtml({ ...evaluated, frameIndex: 0, tick: 0 }),
          issues: inspectFrameLayout(evaluated),
        };
      }
      const composed = composeFrame({
        prepared: layouts ? bindHtmlLayouts(prepared, frame, layouts) : prepared,
        frameIndex: frame,
        viewport: v,
        mediaClicks: clicks,
        customScenes,
        mediaSizes: media.sizes,
        mediaFrames: media.frames,
        surfaceFrames: surface.frames,
        normalizeTimeMetadata: hasHtml,
      });
      return {
        evaluated: composed.frame,
        svg: composed.html,
        issues: composed.issues,
      };
    } catch (error) {
      return { error };
    }
  }, [prepared, initial, media, surface, frame, v, clicks, customScenes, layouts]);
  useEffect(() => {
    if (result && 'error' in result) report(result.error);
  }, [result, report]);
  // 视频 seek、自定义源码或 Canvas 2D / Three.js 首帧渲染期间保留同一场景最后一张完整画面，避免闪空或黑屏。
  // 新投影准备中只保留上一帧成图，不能用新作品重新求值旧场景。null 表示已失败，结束等待。
  const waiting =
    scene === undefined || measuring || media.pending || customScenesPending || surface.pending;
  const rendered = result && 'svg' in result ? result : undefined;
  const previous = useRef<
    { scene: typeof scene; rendered: NonNullable<typeof rendered> } | undefined
  >(undefined);
  const [expiredRequest, setExpiredRequest] = useState<
    { scene: typeof scene; frame: number } | undefined
  >(undefined);
  const last = previous.current;
  // 仅在同一场景内持有旧帧且继续等待时计入旧帧滞留上限；首帧等待（last 为空）与换场景（last.scene !== scene）保持既有行为不变。
  const holdingStaleFrame = waiting && last !== undefined && last.scene === scene;
  const staleHoldExpired =
    holdingStaleFrame &&
    expiredRequest !== undefined &&
    expiredRequest.scene === scene &&
    expiredRequest.frame === frame;
  useLayoutEffect(() => {
    if (!waiting) previous.current = rendered ? { scene, rendered } : undefined;
    if (!holdingStaleFrame) setExpiredRequest(undefined);
    // 播放期间先完成在途帧，再直接追到最新播放头。暂停和切换场景立即放弃旧请求。
    if (playing && (media.pending || surface.pending || measuring)) {
      if (!sampling || sampling.scene !== scene) setSampling({ scene, frame });
    } else if (sampling) setSampling(undefined);
  }, [
    waiting,
    holdingStaleFrame,
    media.pending,
    surface.pending,
    measuring,
    scene,
    rendered,
    playing,
    sampling,
    frame,
  ]);
  useEffect(() => {
    if (!holdingStaleFrame || staleHoldExpired) return;
    // 按单个取帧请求（scene + frame）计时：连续拖动时 frame 持续变化会重置计时器并继续保留最后一张完整画面；
    // 仅当停留在同一帧的取帧请求挂起超过 STALE_FRAME_HOLD_MS 时，才切到「素材帧待解码」占位。
    const timer = setTimeout(() => {
      setExpiredRequest({ scene, frame });
    }, STALE_FRAME_HOLD_MS);
    return () => clearTimeout(timer);
  }, [holdingStaleFrame, staleHoldExpired, scene, frame, last]);
  // 新场景首帧等待真实媒体与自定义画面均就绪后再切换 iframe 的 key，避免先挂载占位文档导致漏绘；
  // 同场景旧帧滞留超过 STALE_FRAME_HOLD_MS 后改为渲染当前帧（呈现「素材帧待解码」占位），等待结束后恢复正常逻辑。
  const holdPrevious = waiting && (!holdingStaleFrame || !staleHoldExpired);
  const displayed = holdPrevious ? last?.rendered : rendered;
  return {
    svg: displayed?.svg ?? '',
    scene: holdPrevious ? last?.scene : scene,
    issues: displayed?.issues ?? [],
    evaluated: displayed?.evaluated,
    failed: Boolean(result && 'error' in result),
  };
}
