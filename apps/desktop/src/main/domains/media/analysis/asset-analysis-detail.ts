import {
  AssetUnderstandingDetailSchema,
  type AssetUnderstanding,
  type AssetUnderstandingDetail,
} from '@linetest/contracts';
import type { AssetAnalysisCache } from './asset-analysis-cache.js';
import {
  needsVisualAnalysis,
  type AnalysisEntry,
  type AnalysisJob,
  type AssetAnalysisServiceOptions,
} from './asset-analysis-types.js';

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
    imageSize: result.imageSize,
    composition: result.composition,
    visualNote: result.visualNote,
    cleanSegments: result.cleanSegments,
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
async function verifyCachedKeyframes(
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

/** 画面补算保留已付费转写。导演可重建损坏的本地缓存，但不能代替用户同意云端识别。 */
export async function analysisRetry(
  cache: AssetAnalysisCache,
  entry: AnalysisEntry,
  options: {
    source: 'user' | 'director';
    signal: AbortSignal | undefined;
    recognition: AssetAnalysisServiceOptions['recognition'];
  },
): Promise<{ job?: AnalysisJob; message?: string } | undefined> {
  const { status, stage } = entry.status;
  const { result } = entry;
  if (status === 'failed' || status === 'unsupported') {
    const rebuild = result && stage !== 'quality' && stage !== 'composition';
    return { job: rebuild ? 'rebuild' : 'load' };
  }
  if (status !== 'done' || !result) return;
  const intact = await verifyCachedKeyframes(cache, result, options.signal);
  if (entry.result !== result || entry.lifetime.signal.aborted || entry.status.status !== 'done')
    return;
  if (!intact) return { job: 'rebuild' };
  return completedRetry(entry.status.transcriptStatus, result, options);
}

function completedRetry(
  status: AnalysisEntry['status']['transcriptStatus'],
  result: AssetUnderstanding,
  options: { source: 'user' | 'director'; recognition: AssetAnalysisServiceOptions['recognition'] },
): { job?: AnalysisJob; message?: string } | undefined {
  if (status === 'transcribing') return;
  if (needsVisualAnalysis(result)) return { job: 'load' };
  if (status === 'failed') {
    if (options.source === 'director' && options.recognition.summary().driver === 'openai_plugin')
      return { message: '重新转写需要用户确认发送到云端' };
    return { job: 'transcript' };
  }
  if (options.source === 'director') return { message: '分析正常，无需重试' };
}
