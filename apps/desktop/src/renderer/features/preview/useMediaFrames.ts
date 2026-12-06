import { useContext, useEffect, useMemo, useState } from 'react';
import type {
  EvaluatedFrame,
  MediaFrameImages,
  MediaSource,
  ProjectedWork,
} from '@linetest/scene-runtime';
import { AssetReaderContext, type AssetContent } from '../../shared/state';
import { VideoFrames } from './video-frames';

interface FrameImages {
  pending: boolean;
  frames: MediaFrameImages;
  sizes: Record<string, MediaSource>;
}
const EMPTY: FrameImages = { pending: false, frames: {}, sizes: {} };

const PENDING = { ...EMPTY, pending: true };

/** 只为当前求值帧的真实图层取图。相同帧请求共用结果，跳转或切换候选时丢弃旧应答。 */
export function useMediaFrames(
  work: ProjectedWork,
  evaluated: EvaluatedFrame | undefined,
  report: (e: unknown) => void,
) {
  const cache = useContext(AssetReaderContext);
  const [videos] = useState(() => new Map<AssetContent, VideoFrames>());
  const signature = JSON.stringify(
    evaluated?.layers.flatMap(({ media }) => (media ? [[media.assetId, media.sourceFrame]] : [])) ??
      [],
  );
  const requests = useMemo(() => {
    const pairs: [string, number][] = JSON.parse(signature);
    return pairs.flatMap(([id, frame]) => {
      const asset = work.assets.find((a) => a.id === id);
      return asset && cache && (asset.kind === 'image' || asset.kind === 'video')
        ? [{ asset, frame, content: cache.get(asset) }]
        : [];
    });
  }, [signature, work.assets, cache]);
  const [result, setResult] = useState<{ requests: typeof requests; images: FrameImages }>();
  const { numerator, denominator } = work.fps;
  useEffect(
    () => () => {
      for (const decoder of videos.values()) decoder.dispose();
      videos.clear();
    },
    [videos],
  );
  useEffect(() => {
    for (const [content, decoder] of videos) {
      if (!requests.some((r) => r.content === content)) {
        decoder.dispose();
        videos.delete(content);
      }
    }
    if (!requests.length) {
      setResult(undefined);
      return;
    }
    const task = new AbortController();
    const frames: Record<string, Record<number, string>> = Object.create(null);
    const sizes: Record<string, MediaSource> = Object.create(null);
    async function load({ asset, frame, content }: (typeof requests)[number]) {
      if (asset.kind === 'video' && !videos.has(content))
        videos.set(content, new VideoFrames(content));
      const decoder = videos.get(content);
      const { image, widthPx, heightPx } = decoder
        ? await decoder.frame((frame * denominator) / numerator, task.signal)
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
  }, [requests, videos, numerator, denominator, report]);
  if (result?.requests === requests) return result.images;
  return requests.length ? PENDING : EMPTY;
}
