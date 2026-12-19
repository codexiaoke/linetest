import { TICKS_PER_SECOND } from '@linetest/contracts';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { inlineMediaImageKey } from '@linetest/scene-runtime';
import type {
  InlineMediaRequest,
  EvaluatedFrame,
  MediaFrameImages,
  MediaSource,
  ProjectedWork,
} from '@linetest/scene-runtime';
import {
  AssetReaderContext,
  useVideoProxies,
  type AssetContent,
  type VideoProxySource,
} from '../../shared/state';
import { plainVideoRatio } from './media/plain-video';
import { readMatteFrame } from './media/matte-frames';
import { VideoDecoderPool } from './media/video-decoder-pool';

export {
  ASSET_RELOAD_BACKOFF_INITIAL_MS,
  ASSET_RELOAD_BACKOFF_MAX_MS,
  MAX_TRANSIENT_PROXY_FAILURES,
} from './media/video-proxy-tracker';
export {
  VideoDecoderPool,
  type DecodeFrameRequest,
  type VideoDecoderHandle,
} from './media/video-decoder-pool';

interface FrameImages {
  canvas?: HTMLCanvasElement | OffscreenCanvas;
  pending: boolean;
  frames: MediaFrameImages;
  sizes: Record<string, MediaSource>;
}

const EMPTY: FrameImages = { pending: false, frames: {}, sizes: {} };
const PENDING: FrameImages = { ...EMPTY, pending: true };

type MediaRef = Pick<
  InlineMediaRequest,
  'assetId' | 'sourceFrame' | 'sourceTick' | 'matte' | 'matteQuality'
>;
type SignedRequest = Omit<MediaRef, 'sourceFrame'> & {
  frame: number;
  mode: 'asset' | 'proxy';
  readyRev: number;
};

/** 单次媒体取帧请求项。 */
export interface MediaFrameRequest extends Pick<MediaRef, 'matte' | 'matteQuality'> {
  readonly asset: ProjectedWork['assets'][number];
  readonly frame: number;
  readonly sourceTick?: number;
  readonly mode: 'asset' | 'proxy';
  readonly content: AssetContent;
}

/** 批量执行当前帧媒体取图的参数。 */
export interface LoadMediaFrameBatchOptions {
  readonly requests: readonly MediaFrameRequest[];
  readonly pool: VideoDecoderPool;
  readonly fps: { readonly numerator: number; readonly denominator: number };
  readonly readIndex: VideoProxySource['readIndex'];
  readonly signal: AbortSignal;
  readonly report: (e: unknown) => void;
}

/**
 * 执行一批当前帧的媒体取图请求；视频走解码器池（含代理失败自动回退原件），
 * 仅在非中止且最终仍失败（如原件本身解码失败）时回调 report。
 */
export async function loadMediaFrameBatch({
  requests,
  pool,
  fps,
  readIndex,
  signal,
  report,
}: LoadMediaFrameBatchOptions): Promise<FrameImages> {
  const frames: Record<string, Record<number, string>> = Object.create(null);
  const sizes: Record<string, MediaSource> = Object.create(null);
  let canvas: HTMLCanvasElement | OffscreenCanvas | undefined;
  async function load(request: MediaFrameRequest) {
    const { asset, frame, mode, content, matte, matteQuality } = request;
    if (matte) {
      const key = inlineMediaImageKey({ assetId: asset.id, ...request });
      const bucket = (frames[key] ??= {});
      bucket[frame] = '';
      bucket[frame] = await readMatteFrame(
        pool,
        asset.sha256 + '@' + fps.numerator + '/' + fps.denominator,
        {
          assetId: asset.id,
          frameIndex: frame,
          matte,
          ...(matteQuality ? { matteQuality } : {}),
        },
        signal,
      );
      return;
    }
    const result =
      asset.kind === 'video'
        ? await pool.decodeFrame({
            content,
            mode,
            // 代理按逐帧时间戳查表，原件由浏览器按源视频时钟定位，避免先量化到作品帧率。
            seconds:
              request.sourceTick === undefined
                ? (frame * fps.denominator) / fps.numerator
                : request.sourceTick / TICKS_PER_SECOND,
            readIndex,
            signal,
          })
        : await content.image();
    if ('canvas' in result) canvas = result.canvas;
    else (frames[asset.id] ??= {})[frame] = result.image;
    sizes[asset.id] = { widthPx: result.widthPx, heightPx: result.heightPx };
  }
  await Promise.all(
    requests.map((r) =>
      load(r).catch((e) => {
        if (!signal.aborted) report(e);
      }),
    ),
  );
  return { pending: false, frames, sizes, ...(canvas ? { canvas } : {}) };
}

function collectLayerMediaRefs(evaluated: EvaluatedFrame | undefined) {
  const list: MediaRef[] = [];
  for (const layer of evaluated?.layers ?? []) {
    if (layer.media) list.push(layer.media);
    if (layer.inlineMedia) list.push(...layer.inlineMedia);
  }
  return list;
}

function shouldUseReadyProxy(
  asset: ProjectedWork['assets'][number] | undefined,
  proxySource: VideoProxySource,
  assetId: string,
): boolean {
  const proxy = proxySource.proxies[assetId];
  return (
    asset?.kind === 'video' &&
    proxy?.status === 'ready' &&
    proxy.sourceSha256 === asset.sha256 &&
    Boolean(proxySource.readIndex)
  );
}

function buildMediaSignature(
  work: ProjectedWork,
  evaluated: EvaluatedFrame | undefined,
  proxySource: VideoProxySource,
  ratio: number,
): string {
  const seen = new Set<string>();
  const entries: SignedRequest[] = [];
  for (const ref of collectLayerMediaRefs(evaluated)) {
    const asset = work.assets.find((a) => a.id === ref.assetId);
    const frame = asset?.kind === 'image' ? 0 : ref.sourceFrame;
    const dedupKey = `${inlineMediaImageKey(ref)}\0${frame}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    const useProxy = !ref.matte && shouldUseReadyProxy(asset, proxySource, ref.assetId);
    const readyRev = useProxy ? (proxySource.readyRevisions?.[ref.assetId] ?? 0) : 0;
    entries.push({
      assetId: ref.assetId,
      sourceTick: asset?.kind === 'video' ? ref.sourceTick : 0,
      frame,
      mode: useProxy ? 'proxy' : 'asset',
      readyRev,
      ...(ref.matte ? { matte: ref.matte } : {}),
      ...(ref.matteQuality ? { matteQuality: ref.matteQuality } : {}),
    });
  }
  return JSON.stringify({ entries, ratio });
}

/**
 * 只为当前求值帧的真实图层取图。相同帧请求共用结果，跳转或切换候选时丢弃旧应答。
 * 视频图层默认走流式协议；当后台 720p 代理变为就绪时自动丢弃原件解码器并切换为代理解码器，回报原件尺寸。
 */
export function useMediaFrames(
  work: ProjectedWork,
  evaluated: EvaluatedFrame | undefined,
  report: (e: unknown) => void,
  playing = false,
) {
  const cache = useContext(AssetReaderContext);
  const proxySource = useVideoProxies();
  const [pool] = useState(
    () =>
      new VideoDecoderPool(undefined, undefined, (failure) => {
        const reporter =
          typeof window !== 'undefined' ? window.linetest?.reportProxyDecodeFailure : undefined;
        return reporter?.(failure);
      }),
  );
  const poolRef = useRef(pool);
  poolRef.current = pool;
  const ratio = playing ? plainVideoRatio(evaluated) : 0;
  const signature = buildMediaSignature(work, evaluated, proxySource, ratio);
  const requests = useMemo<MediaFrameRequest[]>(() => {
    const { entries }: { entries: SignedRequest[] } = JSON.parse(signature);
    return entries.flatMap((entry) => {
      const asset = work.assets.find((a) => a.id === entry.assetId);
      return asset && cache && (asset.kind === 'image' || asset.kind === 'video')
        ? [{ asset, ...entry, content: cache.get(asset) }]
        : [];
    });
  }, [signature, work.assets, cache]);
  const [result, setResult] = useState<{ requests: typeof requests; images: FrameImages }>();
  const { numerator, denominator } = work.fps;
  useEffect(() => {
    const currentPool = poolRef.current;
    currentPool.activate();
    return () => currentPool.disposeAll();
  }, []);
  useEffect(() => {
    poolRef.current.setPlaying(ratio);
  }, [ratio]);
  useEffect(() => {
    poolRef.current.syncProxyStates(proxySource.proxies, proxySource.readyRevisions);
  }, [proxySource.proxies, proxySource.readyRevisions]);
  useEffect(() => {
    const currentPool = poolRef.current;
    currentPool.retain(new Set(requests.map((r) => r.content)));
    if (!requests.length) {
      setResult(undefined);
      return;
    }
    const task = new AbortController();
    void loadMediaFrameBatch({
      requests,
      pool: currentPool,
      fps: { numerator, denominator },
      readIndex: proxySource.readIndex,
      signal: task.signal,
      report,
    }).then((images) => {
      if (!task.signal.aborted) setResult({ requests, images });
    });
    return () => task.abort();
  }, [requests, numerator, denominator, report, proxySource.readIndex]);
  if (result?.requests === requests) return result.images;
  return requests.length ? PENDING : EMPTY;
}
