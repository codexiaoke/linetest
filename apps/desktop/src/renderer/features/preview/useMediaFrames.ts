import { useContext, useEffect, useMemo, useRef, useState } from 'react';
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
 * 管理当前活跃视频解码器集合：支持按需创建原件流式解码器、在代理就绪时销毁旧解码器并无缝切换至代理，
 * 以及在图层离开当前帧或组件卸载时确定性释放所有解码器。
 */
export class VideoDecoderPool {
  private readonly entries = new Map<AssetContent, VideoDecoderEntry>();
  private disposed = false;

  constructor(
    private readonly createDecoder: (
      content: AssetContent,
      options?: VideoFramesOptions,
    ) => VideoFrames = (content, options) => new VideoFrames(content, options),
  ) {}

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
    let entry = this.entries.get(content);
    if (mode === 'proxy' && entry?.mode !== 'proxy' && readIndex) {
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

  /** 组件卸载时释放全部活跃解码器，后续迟到异步回调不会再登记新实例。 */
  disposeAll() {
    this.disposed = true;
    for (const entry of this.entries.values()) entry.decoder.dispose();
    this.entries.clear();
  }

  /** 重新激活（供 React StrictMode 二次挂载复用同一状态实例）。 */
  activate() {
    this.disposed = false;
  }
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
  const requests = useMemo(() => {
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
    const currentPool = poolRef.current;
    currentPool.retain(new Set(requests.map((r) => r.content)));
    if (!requests.length) {
      setResult(undefined);
      return;
    }
    const task = new AbortController();
    const frames: Record<string, Record<number, string>> = Object.create(null);
    const sizes: Record<string, MediaSource> = Object.create(null);
    async function load({ asset, frame, mode, content }: (typeof requests)[number]) {
      const { image, widthPx, heightPx } =
        asset.kind === 'video'
          ? await (
              await currentPool.resolve(content, mode, proxySource.readIndex, task.signal)
            ).frame((frame * denominator) / numerator, task.signal)
          : await content.image();
      (frames[asset.id] ??= {})[frame] = image;
      sizes[asset.id] = { widthPx, heightPx };
    }
    void Promise.all(
      requests.map((r) =>
        load(r).catch((e) => {
          if (!task.signal.aborted) report(e);
        }),
      ),
    ).then(() => {
      if (!task.signal.aborted) setResult({ requests, images: { pending: false, frames, sizes } });
    });
    return () => task.abort();
  }, [requests, numerator, denominator, report, proxySource.readIndex]);
  if (result?.requests === requests) return result.images;
  return requests.length ? PENDING : EMPTY;
}
