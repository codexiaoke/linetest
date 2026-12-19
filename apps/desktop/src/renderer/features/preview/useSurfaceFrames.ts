import { useContext, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type {
  CustomSceneSources,
  EvaluatedFrame,
  FrameSurface,
  ProjectedWork,
  SurfaceFrameImages,
} from '@linetest/scene-runtime';
import { SurfaceHost } from '@linetest/scene-runtime/browser';
import { ensureFilmFonts } from '../../shared/media/film-fonts';
import { AssetReaderContext, type AssetCache } from '../../shared/state';

interface SurfaceResult {
  readonly pending: boolean;
  readonly frames: SurfaceFrameImages;
}

interface SurfaceRequest {
  surface: FrameSurface;
  source: string;
}

/** 自定义画布（Canvas 2D / Three.js）渲染钩子的输入参数。 */
export interface UseSurfaceFramesOptions {
  work: ProjectedWork;
  evaluated: EvaluatedFrame | undefined;
  customScenes: CustomSceneSources;
  playing: boolean;
  report: (error: unknown) => void;
}

const EMPTY: SurfaceResult = { pending: false, frames: {} };
const PENDING: SurfaceResult = { pending: true, frames: {} };

function collectSurfaceRequests(
  evaluated: EvaluatedFrame | undefined,
  customScenes: CustomSceneSources,
): SurfaceRequest[] {
  if (!evaluated) return [];
  const list: SurfaceRequest[] = [];
  for (const layer of evaluated.layers) {
    if (!layer.surface) continue;
    const source = Object.hasOwn(customScenes, layer.surface.path)
      ? customScenes[layer.surface.path]
      : undefined;
    if (source !== undefined) list.push({ surface: layer.surface, source });
  }
  return list;
}

function buildSurfaceSignature(requests: readonly SurfaceRequest[], playing: boolean): string {
  if (!requests.length) return '';
  return JSON.stringify([
    playing ? 'play' : 'still',
    requests.map(({ surface, source }) => [
      surface.clipId,
      surface.path,
      surface.runtime,
      surface.frameIndex,
      surface.localFrame,
      surface.totalFrames,
      surface.fps,
      surface.width,
      surface.height,
      surface.theme,
      surface.props,
      source.length,
    ]),
  ]);
}

function createSurfaceHost(
  assetsRef: RefObject<ProjectedWork['assets']>,
  cacheRef: RefObject<AssetCache | undefined>,
): SurfaceHost {
  return new SurfaceHost({
    async readBytes(assetId) {
      const asset = assetsRef.current.find((a) => a.id === assetId);
      const reader = cacheRef.current;
      if (!asset || !reader) throw new Error('素材未登记或读取桥不可用：' + assetId);
      const blob = await reader.get(asset).blob();
      return {
        mimeType: blob.type || 'application/octet-stream',
        bytes: new Uint8Array(await blob.arrayBuffer()),
      };
    },
  });
}

/**
 * 为当前求值帧中的 Canvas 2D / Three.js 图层执行浏览器端确定性光栅化：
 * - 复用单个持久化 SurfaceHost（单个 WebGL2 上下文 + 片段实例池）；
 * - 播放态启用适度降采样 WebP 保障流畅度，暂停与跳帧使用全分辨率无损 PNG。
 */
export function useSurfaceFrames({
  work,
  evaluated,
  customScenes,
  playing,
  report,
}: UseSurfaceFramesOptions): SurfaceResult {
  const cache = useContext(AssetReaderContext);
  const assetsRef = useRef(work.assets);
  const cacheRef = useRef(cache);
  assetsRef.current = work.assets;
  cacheRef.current = cache;

  const hostRef = useRef<SurfaceHost | undefined>(undefined);
  useEffect(
    () => () => {
      hostRef.current?.dispose();
      hostRef.current = undefined;
    },
    [],
  );

  const requests = useMemo(
    () => collectSurfaceRequests(evaluated, customScenes),
    [evaluated, customScenes],
  );
  const signature = useMemo(() => buildSurfaceSignature(requests, playing), [requests, playing]);
  const [state, setState] = useState<{ signature: string; result: SurfaceResult }>();

  useEffect(() => {
    if (!requests.length) {
      setState(undefined);
      return;
    }
    hostRef.current ??= createSurfaceHost(assetsRef, cacheRef);
    const host = hostRef.current;
    let active = true;
    const renderOptions = playing
      ? ({ format: 'webp', quality: 0.9, resolutionScale: 0.75 } as const)
      : ({ format: 'png', resolutionScale: 1 } as const);

    void (async () => {
      const frames: Record<string, string> = Object.create(null);
      for (const { surface, source } of requests) {
        if (!active) return;
        try {
          await ensureFilmFonts();
          frames[surface.clipId] = await host.renderFrame(surface, source, renderOptions);
        } catch (error) {
          if (active) report(error);
        }
      }
      if (active) setState({ signature, result: { pending: false, frames } });
    })();

    return () => {
      active = false;
    };
  }, [requests, signature, playing, report]);

  if (!requests.length) return EMPTY;
  if (state?.signature === signature) return state.result;
  return PENDING;
}
