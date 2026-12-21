import { rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { AssetAnalysisStatus, AssetRecord, AssetUnderstanding } from '@linetest/contracts';
import { ANALYZER_REVISION, type AssetAnalysisCache } from './asset-analysis-cache.js';
import {
  analysisFfmpeg,
  checkAnalysisContainer,
  withAnalysisSource,
  type AnalysisSourceHost,
} from './asset-analysis-source.js';
import {
  analyzeAudio,
  detectAudioBeats,
  detectShots,
  extractShotKeyframes,
} from '../engine/index.js';
import { withCleanSegments } from './clean-transcript.js';

/** 对宿主登记的原片顺序运行各阶段，阶段之间让代理优先，计算成功后整体发布缓存。 */
export async function analyzeRegisteredMedia(input: {
  asset: AssetRecord;
  kind: 'video' | 'audio';
  host: AnalysisSourceHost;
  signal: AbortSignal;
  cache: AssetAnalysisCache;
  ffmpegPath: string | undefined;
  waitForProxies: (signal: AbortSignal) => Promise<void>;
  stage: (
    stage: NonNullable<AssetAnalysisStatus['stage']>,
    progress: number,
    shotCount?: number,
  ) => void;
  transcribe: (
    path: string,
    verifyUnchanged: () => Promise<void>,
  ) => Promise<AssetUnderstanding['transcript']>;
}) {
  const { kind, asset, signal, cache, stage, waitForProxies } = input;
  stage(kind === 'video' ? 'shots' : 'audio', 0.05);
  const binary = await analysisFfmpeg(input.ffmpegPath, signal);
  const staging = await cache.stage();
  try {
    const { fresh, keyframesDir } = await withAnalysisSource(
      input.host,
      asset,
      signal,
      async (path, verifyUnchanged) => {
        await checkAnalysisContainer(binary, path, kind, signal);
        const shots = kind === 'video' ? await detectShots(binary, path, { signal }) : [];

        if (shots.length) stage('keyframes', 0.35, shots.length);
        await waitForProxies(signal);
        const frames = shots.length
          ? await extractShotKeyframes(binary, path, shots, {
              outputDir: staging,
              widthPx: 480,
              concurrency: 1,
              signal,
            })
          : [];
        stage('audio', 0.65);
        await waitForProxies(signal);
        const audio = await analyzeAudio(
          binary,
          path,
          kind === 'audio' ? { signal, detectBeats: true } : { signal },
        );
        const durationTicks = shots.at(-1)?.endTick ?? asset.durationTicks;
        const fresh: AssetUnderstanding = {
          analyzerRevision: ANALYZER_REVISION,
          sha256: asset.sha256,
          kind,
          ...(durationTicks && { durationTicks }),
          shots,
          keyframes: await cache.describeFrames(frames, signal),
          audio:
            audio.hasAudio && audio.truePeakDbtp === -Infinity
              ? { ...audio, truePeakDbtp: '-Infinity' }
              : audio,
          transcript: audio.hasAudio
            ? await input.transcribe(path, verifyUnchanged)
            : { status: 'no_audio' },
          analyzedAt: new Date().toISOString(),
        };
        return {
          fresh: withCleanSegments(fresh),
          keyframesDir: frames[0] && dirname(frames[0].path),
        };
      },
    );
    await cache.publish(staging, fresh, keyframesDir, signal);
    // 先交付基础缓存，质量阶段中止或失败后仍能复用已完成的转写。
    return { fresh, binary };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** 仅导演点名视频原声或抽出的音轨时补测，不重跑镜头、响度和转写，也不替换已有分析缓存。 */
export async function detectRegisteredBeats(
  host: AnalysisSourceHost,
  asset: AssetRecord,
  signal: AbortSignal,
  ffmpegPath?: string,
) {
  const binary = await analysisFfmpeg(ffmpegPath, signal);
  return withAnalysisSource(host, asset, signal, async (path) => {
    await checkAnalysisContainer(binary, path, 'audio', signal);
    return detectAudioBeats(binary, path, { signal });
  });
}
