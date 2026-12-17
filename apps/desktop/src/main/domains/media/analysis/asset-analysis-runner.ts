import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { AssetAnalysisStatus, AssetRecord, AssetUnderstanding } from '@linetest/contracts';
import { prepareRecognitionWav } from '../../../infra/media/speech-recognition-wav.js';
import { CompositionAssetError } from '../engine/composition-assets.js';
import { analyzeShotComposition, COMPOSITION_REVISION } from '../engine/shot-composition.js';
import { analyzeShotQuality, QUALITY_REVISION } from '../engine/shot-quality.js';
import type { AssetAnalysisCache } from './asset-analysis-cache.js';
import type { AnalysisOrigins, GlobalAnalysisCache } from './asset-analysis-global-cache.js';
import { analyzeRegisteredImage } from './asset-analysis-image.js';
import { describeAsset } from './visual-notes.js';
import { analyzeRegisteredMedia } from './asset-analysis-pipeline.js';
import {
  analysisFfmpeg,
  checkAnalysisContainer,
  withAnalysisSource,
} from './asset-analysis-source.js';
import {
  analysisEligibility,
  needsVisualAnalysis,
  type AnalysisEntry,
  type AnalysisJob,
  type AssetAnalysisServiceOptions,
} from './asset-analysis-types.js';
import { withCleanSegments } from './clean-transcript.js';

export interface AnalysisRunnerContext {
  readonly options: AssetAnalysisServiceOptions;
  readonly cache: AssetAnalysisCache;
  readonly getConfigVersion: () => number;
  readonly setStage: (
    entry: AnalysisEntry,
    stage: NonNullable<AssetAnalysisStatus['stage']>,
    progress: number,
    shotCount?: number,
  ) => void;
}

function waitingForRecognition(
  ctx: AnalysisRunnerContext,
  entry: AnalysisEntry,
  config = ctx.options.recognition.summary(),
) {
  if (!config.configured) return 'not_configured' as const;
  if (config.driver === 'openai_plugin' && entry.consent !== ctx.getConfigVersion())
    return 'awaiting_consent' as const;
  return undefined;
}

async function runSingleVisualStage(
  ctx: AnalysisRunnerContext,
  input: {
    entry: AnalysisEntry;
    result: AssetUnderstanding;
    stage: 'quality' | 'composition';
    signal: AbortSignal;
    verifiedBinary?: string | undefined;
  },
): Promise<AssetUnderstanding | undefined> {
  const { entry, result, stage, signal, verifiedBinary } = input;
  ctx.setStage(entry, stage, stage === 'quality' ? 0.9 : 0.93, result.shots.length);
  await ctx.options.waitForProxies(signal);
  if (stage === 'composition') delete entry.compositionError;
  return withAnalysisSource(ctx.options, entry.asset, signal, async (path) => {
    try {
      const binary = verifiedBinary ?? (await analysisFfmpeg(ctx.options.ffmpegPath(), signal));
      await checkAnalysisContainer(binary, path, 'video', signal);
      if (stage === 'quality') {
        const qualities = await analyzeShotQuality(binary, path, { shots: result.shots }, signal);
        return {
          ...result,
          qualityRevision: QUALITY_REVISION,
          shots: result.shots.map((shot, i) => ({
            ...shot,
            ...qualities[i],
          })),
        };
      }
      const compositions = await analyzeShotComposition(binary, path, result.shots, {
        signal,
        onProgress: (done) => {
          ctx.setStage(entry, stage, 0.93 + (0.06 * done) / result.shots.length);
        },
      });
      if (compositions.length !== result.shots.length) throw new Error('构图检测不完整');
      return {
        ...result,
        compositionRevision: COMPOSITION_REVISION,
        shots: result.shots.map((shot, i) => ({ ...shot, composition: compositions[i] })),
      };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof CompositionAssetError) entry.compositionError = error.message;
      return undefined;
    }
  });
}

/** 两个阶段分别核验原件并原子发布。任一失败不回滚已完成的阶段，也不阻塞另一阶段。 */
async function addVisualAnalysis(
  ctx: AnalysisRunnerContext,
  entry: AnalysisEntry,
  base: AssetUnderstanding,
  options: { signal: AbortSignal; verifiedBinary?: string | undefined },
): Promise<AssetUnderstanding> {
  const { signal, verifiedBinary } = options;
  let result = base;
  for (const stage of ['quality', 'composition'] as const) {
    if (stage === 'quality' ? result.qualityRevision : result.compositionRevision) continue;
    const next = await runSingleVisualStage(ctx, { entry, result, stage, signal, verifiedBinary });
    if (!next) continue;
    try {
      await ctx.cache.update(next, signal);
      result = next;
    } catch {
      signal.throwIfAborted();
    }
  }
  return result;
}

async function runTranscript(
  ctx: AnalysisRunnerContext,
  input: {
    entry: AnalysisEntry;
    path: string;
    signal: AbortSignal;
    verifyUnchanged: () => Promise<void>;
    cachedKind?: 'audio' | 'video' | undefined;
  },
): Promise<AssetUnderstanding['transcript']> {
  const { entry, path, signal, verifyUnchanged, cachedKind } = input;
  if (analysisEligibility(entry.asset) === 'audio_only') return { status: 'not_applicable' };
  if (!cachedKind) ctx.setStage(entry, 'transcript', 0.8);
  const config = ctx.options.recognition.summary();
  const waiting = waitingForRecognition(ctx, entry, config);
  if (waiting) return { status: waiting };
  const version = ctx.getConfigVersion();
  let wavDir: string | undefined;
  try {
    if (cachedKind) {
      const binary = await analysisFfmpeg(ctx.options.ffmpegPath(), signal);
      await checkAnalysisContainer(binary, path, cachedKind, signal);
      if (version !== ctx.getConfigVersion()) return { status: 'not_configured' };
    }
    let filePath = path;
    if (config.driver === 'openai_plugin') {
      // 云端只接收独占暂存的 WAV。转码后再核对原件及授权代，崩溃残留由作品下次打开清理。
      wavDir = await ctx.cache.stage();
      filePath = join(wavDir, 'recognition.wav');
      await prepareRecognitionWav(
        { kind: 'file', filePath: path },
        filePath,
        signal,
        ctx.options.ffmpegPath(),
      );
      await verifyUnchanged();
      if (version !== ctx.getConfigVersion()) return { status: 'not_configured' };
    }
    signal.throwIfAborted();
    const result = await ctx.options.recognition.transcribe(
      { kind: 'file', filePath },
      { pronunciationDict: ctx.options.dictionary() },
      signal,
    );
    signal.throwIfAborted();
    if (version === ctx.getConfigVersion()) return { status: 'done', result };
  } catch {
    signal.throwIfAborted();
    if (version === ctx.getConfigVersion())
      return { status: 'failed', error: '语音识别失败，请检查识别配置后重试' };
  } finally {
    if (wavDir) await rm(wavDir, { recursive: true, force: true });
  }
  // 配置在识别中切换，重新按新驱动的授权规则处理。
  return { status: 'not_configured' };
}

function recordGlobalOrigins(
  entry: AnalysisEntry,
  local: AssetUnderstanding | undefined,
  restored: AssetUnderstanding,
): void {
  if (!local) entry.origins.base = 'global';
  if (!local?.qualityRevision && restored.qualityRevision) entry.origins.quality = 'global';
  if (!local?.compositionRevision && restored.compositionRevision)
    entry.origins.composition = 'global';
  if (restored.transcript.status === 'done' && restored.transcript !== local?.transcript)
    entry.origins.transcript = 'global';
}

/** 全局副本只在原件通过本作品的身份核验后落地。共享缓存读写失败不得中断作品内分析。 */
async function restoreAnalysisCache(
  ctx: AnalysisRunnerContext,
  entry: AnalysisEntry,
  job: AnalysisJob,
  options: { signal: AbortSignal; global?: GlobalAnalysisCache | undefined },
): Promise<AssetUnderstanding | undefined> {
  const { signal, global } = options;
  const { asset } = entry;
  const local =
    job === 'transcript' && entry.result
      ? entry.result
      : await ctx.cache.load(asset.sha256, asset.kind, signal, job === 'rebuild');
  // 从作品磁盘重读后所有字段重新视为未知。仅当前队列里的同一份内存结果可保留来源。
  if (!local || local !== entry.result) entry.origins = {};
  const complete =
    local &&
    !needsVisualAnalysis(local) &&
    (local.kind === 'audio' || (local.visualNote && local.shots.every((s) => s.visualNote))) &&
    (!local.audio.hasAudio || local.transcript.status === 'done');
  if (!global || complete) return local;
  return withAnalysisSource(ctx.options, asset, signal, async () => {
    try {
      const restored = await global.restore({
        local: ctx.cache,
        sha: asset.sha256,
        kind: asset.kind,
        base: local,
        signal,
      });
      if (restored && restored !== local) recordGlobalOrigins(entry, local, restored);
      return restored;
    } catch {
      signal.throwIfAborted();
      console.warn('无法读取跨作品分析缓存');
      return local;
    }
  });
}

function normalizeCachedTranscriptEligibility(
  asset: AssetRecord,
  cached: AssetUnderstanding,
): AssetUnderstanding {
  // 转写适用性属于登记来源；同指纹的导入录音仍可复用统计并独立补转写。
  if (cached.audio.hasAudio && analysisEligibility(asset) === 'audio_only') {
    return { ...cached, cleanSegments: undefined, transcript: { status: 'not_applicable' } };
  }
  if (cached.transcript.status === 'not_applicable') {
    return { ...cached, transcript: { status: 'not_configured' } };
  }
  return cached;
}

async function resolveAnalysisResult(
  ctx: AnalysisRunnerContext,
  input: {
    entry: AnalysisEntry;
    kind: 'video' | 'audio';
    job: AnalysisJob;
    cached: AssetUnderstanding | undefined;
    signal: AbortSignal;
  },
): Promise<AssetUnderstanding> {
  const { entry, kind, job, cached, signal } = input;
  const { asset } = entry;
  if (job === 'transcript' && cached) {
    const result = await withAnalysisSource(ctx.options, asset, signal, async (path, verify) => {
      // 同指纹的另一登记可能已完成识别；本登记仍独立核验原件。
      if (cached.transcript.status === 'done') return cached;
      return withCleanSegments({
        ...cached,
        transcript: await runTranscript(ctx, {
          entry,
          path,
          signal,
          verifyUnchanged: verify,
          cachedKind: kind,
        }),
      });
    });
    if (result !== cached) await ctx.cache.update(result, signal);
    return result;
  }
  if (cached?.kind === 'video' && (!cached.qualityRevision || !cached.compositionRevision)) {
    return addVisualAnalysis(ctx, entry, cached, { signal });
  }
  if (cached) {
    const verified = await withAnalysisSource(ctx.options, asset, signal, async () => cached);
    return normalizeCachedTranscriptEligibility(asset, verified);
  }
  const { fresh, binary } = await analyzeRegisteredMedia({
    kind,
    asset,
    host: ctx.options,
    signal,
    cache: ctx.cache,
    ffmpegPath: ctx.options.ffmpegPath(),
    waitForProxies: ctx.options.waitForProxies,
    stage: (stage, progress, shotCount) => ctx.setStage(entry, stage, progress, shotCount),
    transcribe: (path, verify) =>
      runTranscript(ctx, { entry, path, signal, verifyUnchanged: verify }),
  });
  return fresh.kind === 'video'
    ? addVisualAnalysis(ctx, entry, fresh, { signal, verifiedBinary: binary })
    : fresh;
}

function collectComputedOrigins(
  cached: AssetUnderstanding | undefined,
  result: AssetUnderstanding,
): AnalysisOrigins {
  // 与还原后的基线比较，只标记实际完成的阶段。重开旧作品或单纯命中缓存不会触发发布。
  const computed: AnalysisOrigins = {};
  if (!cached) computed.base = 'computed';
  if (!cached?.qualityRevision && result.qualityRevision) computed.quality = 'computed';
  if (!cached?.compositionRevision && result.compositionRevision) computed.composition = 'computed';
  if (result.transcript.status === 'done' && result.transcript !== cached?.transcript)
    computed.transcript = 'computed';
  return computed;
}

/** 执行单个素材分析作业，负责全局缓存还原、增量补算与跨作品发布。 */
export async function executeAnalysisJob(
  ctx: AnalysisRunnerContext,
  input: {
    entry: AnalysisEntry;
    job: AnalysisJob;
    signal: AbortSignal;
    generation: number;
    global?: GlobalAnalysisCache | undefined;
  },
): Promise<AssetUnderstanding | undefined> {
  const { entry, job, signal, generation, global } = input;
  const { asset } = entry;
  if (asset.kind !== 'video' && asset.kind !== 'audio' && asset.kind !== 'image') return undefined;
  await ctx.options.waitForProxies(signal);
  signal.throwIfAborted();
  const cached = await restoreAnalysisCache(ctx, entry, job, { signal, global });
  if (asset.kind === 'image') ctx.setStage(entry, 'composition', 0.2);
  const base =
    asset.kind === 'image'
      ? await analyzeRegisteredImage(ctx.options, ctx.cache, entry, { cached, signal })
      : {
          result: await resolveAnalysisResult(ctx, {
            entry,
            kind: asset.kind,
            job,
            cached,
            signal,
          }),
          imageJpeg: undefined,
        };
  const { result, patch } = await describeAsset(ctx.cache, ctx.options, base.result, {
    asset,
    signal,
    imageJpeg: base.imageJpeg,
  });
  const computed = collectComputedOrigins(cached, result);
  Object.assign(entry.origins, computed);
  if (global && (patch || Object.keys(computed).length)) {
    await global
      .save({ local: ctx.cache, result, origins: entry.origins, generation, signal, patch })
      .catch(() => {
        if (!signal.aborted) console.warn('无法保存跨作品分析缓存');
      });
  }
  signal.throwIfAborted();
  return result;
}
