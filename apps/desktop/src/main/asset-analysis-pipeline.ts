import { rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { AssetAnalysisStatus, AssetRecord, AssetUnderstanding } from '@linetest/contracts';
import { ANALYZER_REVISION, type AssetAnalysisCache } from './asset-analysis-cache.js';
import { analysisFfmpeg, checkAnalysisContainer } from './asset-analysis-source.js';
import { analyzeAudio, detectShots, extractShotKeyframes } from './media-analysis/index.js';

/** 对已验证的私有原件快照顺序运行各阶段，阶段之间让代理优先，计算成功后整体发布缓存。 */
export async function analyzeRegisteredMedia(input: {
  asset: AssetRecord;
  kind: 'video' | 'audio';
  path: string;
  signal: AbortSignal;
  cache: AssetAnalysisCache;
  ffmpegPath: string | undefined;
  waitForProxies: (signal: AbortSignal) => Promise<void>;
  stage: (
    stage: NonNullable<AssetAnalysisStatus['stage']>,
    progress: number,
    shotCount?: number,
  ) => void;
  transcribe: () => Promise<AssetUnderstanding['transcript']>;
}) {
  const { kind, path, asset, signal, cache, stage, waitForProxies } = input;
  stage(kind === 'video' ? 'shots' : 'audio', 0.05);
  const binary = await analysisFfmpeg(input.ffmpegPath, signal);
  await checkAnalysisContainer(binary, path, kind, signal);
  const staging = await cache.stage(asset.sha256);
  try {
    const shots = kind === 'video' ? await detectShots(binary, path, { signal }) : [];

    if (shots.length) stage('keyframes', 0.35, shots.length);
    await waitForProxies(signal);
    const frames = shots.length
      ? await extractShotKeyframes(binary, path, shots, staging, { concurrency: 1, signal })
      : [];
    stage('audio', 0.65);
    await waitForProxies(signal);
    const audio = await analyzeAudio(binary, path, { signal });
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
      transcript: audio.hasAudio ? await input.transcribe() : { status: 'no_audio' },
      analyzedAt: new Date().toISOString(),
    };
    await cache.publish(staging, fresh, frames[0] && dirname(frames[0].path), signal);
    return fresh;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
