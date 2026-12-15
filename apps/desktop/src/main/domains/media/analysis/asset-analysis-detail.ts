import {
  AssetUnderstandingDetailSchema,
  type AssetUnderstanding,
  type AssetUnderstandingDetail,
} from '@linetest/contracts';
import type { AssetAnalysisCache } from './asset-analysis-cache.js';
import type { AnalysisEntry } from './asset-analysis-types.js';

/** 只投影当前登记代已验证的结果。单帧读取失败仅标记该帧，由用户决定是否重算。 */
export async function readAssetUnderstandingDetail(input: {
  entry: AnalysisEntry;
  result: AssetUnderstanding;
  cache: AssetAnalysisCache;
  includeKeyframes: boolean;
  serviceSignal: AbortSignal;
}): Promise<AssetUnderstandingDetail> {
  const { entry, result, cache, includeKeyframes, serviceSignal } = input;
  const shots: AssetUnderstandingDetail['shots'] = [];
  for (const shot of result.shots) {
    const key = result.keyframes[shot.index];
    if (entry.lifetime.signal.aborted || serviceSignal.aborted) {
      throw new Error('读取期间作品或素材登记已变更');
    }
    if (includeKeyframes && key) {
      const jpeg = await cache.frame(result.sha256, key).catch(() => null);
      shots.push({ ...shot, jpeg });
    } else {
      shots.push(shot);
    }
  }
  if (entry.lifetime.signal.aborted || serviceSignal.aborted) {
    throw new Error('读取期间作品或素材登记已变更');
  }
  const transcript = result.transcript;
  return AssetUnderstandingDetailSchema.parse({
    shots,
    transcript:
      transcript.status === 'done'
        ? {
            status: 'done',
            segments: transcript.result.segments.map(({ startTick, endTick, text }) => ({
              startTick,
              endTick,
              text,
            })),
          }
        : transcript,
  });
}

/** 校验已完成分析条目的全部关键帧缓存是否完好。 */
export async function verifyCachedKeyframes(
  cache: AssetAnalysisCache,
  result: AssetUnderstanding,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    for (const key of result.keyframes) {
      await cache.frame(result.sha256, key);
      signal?.throwIfAborted();
    }
    return true;
  } catch {
    // 本轮取消只中止缓存核查，不能当作缺帧重建，也不打断作品共享分析。
    signal?.throwIfAborted();
    return false;
  }
}
