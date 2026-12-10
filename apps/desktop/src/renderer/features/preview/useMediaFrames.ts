import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { VideoProxyState } from '@linetest/contracts';
import type {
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
import { VideoFrames, type VideoFramesOptions } from './video-frames';

interface FrameImages {
  pending: boolean;
  frames: MediaFrameImages;
  sizes: Record<string, MediaSource>;
}
interface VideoDecoderEntry {
  decoder: VideoFrames;
  mode: 'asset' | 'proxy';
}
const EMPTY: FrameImages = { pending: false, frames: {}, sizes: {} };

const PENDING = { ...EMPTY, pending: true };

/**
 * 管理当前活跃视频解码器集合：支持按需创建原件流式解码器、在代理就绪时销毁旧解码器并无缝切换至代理、
 * 在代理解码失败时销毁并静默回退原件解码器，以及在图层离开当前帧或组件卸载时确定性释放所有解码器。
 */
export class VideoDecoderPool {
  private readonly entries = new Map<AssetContent, VideoDecoderEntry>();
  /** 记录已发生代理解码失败的“素材 ID + sha256”键；在该组合离开 ready 后再次变为 ready 前不再尝试代理。 */
  private readonly failedProxyKeys = new Set<string>();
  private disposed = false;

  constructor(
    private readonly createDecoder: (
      content: AssetContent,
      options?: VideoFramesOptions,
    ) => VideoFrames = (content, options) => new VideoFrames(content, options),
  ) {}

  private static proxyKey(assetId: string, sha256: string) {
    return `${assetId}:${sha256}`;
  }

  /** 根据最新代理状态快照解除已离开 ready 态的降级标记，使代理自愈重建并再次 ready 时可恢复热切换。 */
  syncProxyStates(proxies: Readonly<Record<string, VideoProxyState>>) {
    for (const key of [...this.failedProxyKeys]) {
      const sep = key.lastIndexOf(':');
      if (sep <= 0) {
        this.failedProxyKeys.delete(key);
        continue;
      }
      const assetId = key.slice(0, sep);
      const sha256 = key.slice(sep + 1);
      const state = proxies[assetId];
      if (state?.status !== 'ready' || state.sourceSha256 !== sha256) {
        this.failedProxyKeys.delete(key);
      }
    }
  }

  /** 清理已不在活跃请求集合中的旧视频解码器。 */
  retain(activeContents: ReadonlySet<AssetContent>) {
    for (const [content, entry] of this.entries) {
      if (!activeContents.has(content)) {
        entry.decoder.dispose();
        this.entries.delete(content);
      }
    }
  }

  /** 按当前代理状态取得或升级视频解码器；代理刚就绪时先销毁原件解码器再换用代理。 */
  async resolve(
    content: AssetContent,
    mode: 'asset' | 'proxy',
    readIndex: VideoProxySource['readIndex'],
    signal: AbortSignal,
  ): Promise<VideoFrames> {
    const key = VideoDecoderPool.proxyKey(content.assetId, content.sha256);
    const effectiveMode: 'asset' | 'proxy' =
      mode === 'proxy' && !this.failedProxyKeys.has(key) ? 'proxy' : 'asset';
    let entry = this.entries.get(content);
    if (effectiveMode === 'asset' && entry?.mode === 'proxy') {
      entry.decoder.dispose();
      this.entries.delete(content);
      entry = undefined;
    }
    if (effectiveMode === 'proxy' && entry?.mode !== 'proxy' && readIndex) {
      try {
        const index = await readIndex(content.assetId, content.sha256);
        signal.throwIfAborted();
        if (this.disposed) throw new Error('预览已卸载');
        if (index.sourceSha256 === content.sha256) {
          const latest = this.entries.get(content);
          if (latest?.mode === 'proxy') {
            entry = latest;
          } else {
            // 代理在会话中途就绪时销毁旧的原件解码器，避免继续占用流式连接与解码资源。
            latest?.decoder.dispose();
            entry = {
              decoder: this.createDecoder(content, { proxyIndex: index }),
              mode: 'proxy',
            };
            this.entries.set(content, entry);
          }
        }
      } catch (error) {
        if (signal.aborted || this.disposed) throw error;
        // 代理索引暂不可用时静默回退原件流式解码，不打扰用户。
      }
    }
    if (!entry) {
      signal.throwIfAborted();
      if (this.disposed) throw new Error('预览已卸载');
      entry = { decoder: this.createDecoder(content), mode: 'asset' };
      this.entries.set(content, entry);
    }
    return entry.decoder;
  }

  /**
   * 为指定视频素材抽取给定秒数的帧；当使用代理解码器加载或取帧失败时，
   * 自动销毁该代理解码器并移出池、拉黑该素材+sha256，并立即使用原件解码器重试本次请求。
   */
  async decodeFrame(
    content: AssetContent,
    mode: 'asset' | 'proxy',
    seconds: number,
    readIndex: VideoProxySource['readIndex'],
    signal: AbortSignal,
  ) {
    const decoder = await this.resolve(content, mode, readIndex, signal);
    const currentEntry = this.entries.get(content);
    const usedProxy = currentEntry?.decoder === decoder && currentEntry.mode === 'proxy';
    try {
      return await decoder.frame(seconds, signal);
    } catch (error) {
      if (!usedProxy || signal.aborted || this.disposed) throw error;
      decoder.dispose();
      if (this.entries.get(content)?.decoder === decoder) {
        this.entries.delete(content);
      }
      this.failedProxyKeys.add(VideoDecoderPool.proxyKey(content.assetId, content.sha256));
      const fallback = await this.resolve(content, 'asset', undefined, signal);
      return fallback.frame(seconds, signal);
    }
  }

  /** 组件卸载时释放全部活跃解码器，后续迟到异步回调不会再登记新实例。 */
  disposeAll() {
    this.disposed = true;
    for (const entry of this.entries.values()) entry.decoder.dispose();
    this.entries.clear();
    this.failedProxyKeys.clear();
  }

  /** 重新激活（供 React StrictMode 二次挂载复用同一状态实例）。 */
  activate() {
    this.disposed = false;
  }
}

/** 单次媒体取帧请求项。 */
export interface MediaFrameRequest {
  readonly asset: ProjectedWork['assets'][number];
  readonly frame: number;
  readonly mode: 'asset' | 'proxy';
  readonly content: AssetContent;
}

/**
 * 执行一批当前帧的媒体取图请求；视频走解码器池（含代理失败自动回退原件），
 * 仅在非中止且最终仍失败（如原件本身解码失败）时回调 report。
 */
export async function loadMediaFrameBatch(
  requests: readonly MediaFrameRequest[],
  pool: VideoDecoderPool,
  fps: { readonly numerator: number; readonly denominator: number },
  readIndex: VideoProxySource['readIndex'],
  signal: AbortSignal,
  report: (e: unknown) => void,
): Promise<FrameImages> {
  const frames: Record<string, Record<number, string>> = Object.create(null);
  const sizes: Record<string, MediaSource> = Object.create(null);
  async function load({ asset, frame, mode, content }: MediaFrameRequest) {
    const { image, widthPx, heightPx } =
      asset.kind === 'video'
        ? await pool.decodeFrame(
            content,
            mode,
            (frame * fps.denominator) / fps.numerator,
            readIndex,
            signal,
          )
        : await content.image();
    (frames[asset.id] ??= {})[frame] = image;
    sizes[asset.id] = { widthPx, heightPx };
  }
  await Promise.all(
    requests.map((r) =>
      load(r).catch((e) => {
        if (!signal.aborted) report(e);
      }),
    ),
  );
  return { pending: false, frames, sizes };
}

/**
 * 只为当前求值帧的真实图层取图。相同帧请求共用结果，跳转或切换候选时丢弃旧应答。
 * 视频图层默认走流式协议；当后台 720p 代理变为就绪时自动丢弃原件解码器并切换为代理解码器，回报原件尺寸。
 */
export function useMediaFrames(
  work: ProjectedWork,
  evaluated: EvaluatedFrame | undefined,
  report: (e: unknown) => void,
) {
  const cache = useContext(AssetReaderContext);
  const proxySource = useVideoProxies();
  const [pool] = useState(() => new VideoDecoderPool());
  const poolRef = useRef(pool);
  poolRef.current = pool;
  const signature = JSON.stringify(
    evaluated?.layers.flatMap(({ media }) => {
      if (!media) return [];
      const asset = work.assets.find((a) => a.id === media.assetId);
      const proxy = proxySource.proxies[media.assetId];
      const mode =
        asset?.kind === 'video' &&
        proxy?.status === 'ready' &&
        proxy.sourceSha256 === asset.sha256 &&
        Boolean(proxySource.readIndex)
          ? 'proxy'
          : 'asset';
      return [[media.assetId, media.sourceFrame, mode]];
    }) ?? [],
  );
  const requests = useMemo<MediaFrameRequest[]>(() => {
    const tuples: [string, number, 'asset' | 'proxy'][] = JSON.parse(signature);
    return tuples.flatMap(([id, frame, mode]) => {
      const asset = work.assets.find((a) => a.id === id);
      return asset && cache && (asset.kind === 'image' || asset.kind === 'video')
        ? [{ asset, frame, mode, content: cache.get(asset) }]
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
    poolRef.current.syncProxyStates(proxySource.proxies);
  }, [proxySource.proxies]);
  useEffect(() => {
    const currentPool = poolRef.current;
    currentPool.retain(new Set(requests.map((r) => r.content)));
    if (!requests.length) {
      setResult(undefined);
      return;
    }
    const task = new AbortController();
    void loadMediaFrameBatch(
      requests,
      currentPool,
      { numerator, denominator },
      proxySource.readIndex,
      task.signal,
      report,
    ).then((images) => {
      if (!task.signal.aborted) setResult({ requests, images });
    });
    return () => task.abort();
  }, [requests, numerator, denominator, report, proxySource.readIndex]);
  if (result?.requests === requests) return result.images;
  return requests.length ? PENDING : EMPTY;
}
