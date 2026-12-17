import {
  privateAudioSource,
  type AssetAnalysisStatus,
  type AssetRecord,
  type AssetUnderstanding,
  type PronunciationRule,
} from '@linetest/contracts';
import type { SpeechRecognizerPort } from '../../../infra/editor-ports.js';
import { MediaAnalysisError } from '../engine/index.js';
import type { AnalysisOrigins, GlobalAnalysisCache } from './asset-analysis-global-cache.js';
import type { DescribeVisual } from './visual-notes.js';
import type { AnalysisSourceHost } from './asset-analysis-source.js';

export type AnalysisJob = 'load' | 'rebuild' | 'transcript';

export interface AnalysisEntry {
  asset: AssetRecord;
  status: AssetAnalysisStatus;
  lifetime: AbortController;
  cacheGeneration: number;
  result?: AssetUnderstanding;
  origins: AnalysisOrigins;
  consent?: number;
  compositionError?: string;
}

/** 视觉描述由宿主按需注入，默认不会向外部传递任何素材。 */
export interface AssetAnalysisServiceOptions extends AnalysisSourceHost {
  globalCache?: GlobalAnalysisCache;
  describeVisual?: DescribeVisual;
  signal: AbortSignal;
  recognition: SpeechRecognizerPort;
  dictionary: () => readonly PronunciationRule[] | undefined;
  ffmpegPath: () => string | undefined;
  waitForProxies: (signal: AbortSignal) => Promise<void>;
  changed: () => void;
}

const PUBLIC_SOURCE_ERRORS = new Set([
  '登记的素材文件无法读取或身份已变化',
  '登记的素材内容指纹不符或文件已变化',
  '未找到可用的 LGPL FFmpeg',
]);

const PUBLIC_INSPECTION_ERRORS = new Set([
  '抽帧时间超出素材画面时长',
  '无法确定素材时长',
  '登记的素材内容指纹不符或文件已变化',
  '登记的素材文件无法读取或身份已变化',
  '未找到可用的 LGPL FFmpeg',
]);

const STAGE_FALLBACK_ERRORS = {
  shots: '无法读取或切分视频镜头',
  keyframes: '无法生成镜头关键帧',
  quality: '无法分析画面质量',
  composition: '无法分析画面构图',
  audio: '无法完成音频分析',
  transcript: '无法保存转写结果',
} as const;

/** 登记来源优先于现有路径，已移出作品的口播也只能做本作品内统计。 */
export function analysisEligibility(asset: AssetRecord) {
  const source = privateAudioSource(asset);
  if (source === 'generated') return 'skip';
  if (source === 'recording') return asset.kind === 'audio' ? 'audio_only' : 'skip';
  return asset.kind === 'video' || asset.kind === 'audio' || asset.kind === 'image'
    ? 'full'
    : 'skip';
}

/** 无需后台分析的素材在分析队列建立前也可直接查询。 */
export const initialAnalysisStatus = (asset: AssetRecord): AssetAnalysisStatus => ({
  status: analysisEligibility(asset) === 'skip' ? 'skipped' : 'queued',
  progress: 0,
  shotCount: 0,
  segmentCount: 0,
});

export function publicAnalysisError(error: unknown, stage: AnalysisEntry['status']['stage']) {
  if (error instanceof MediaAnalysisError && error.code === 'UNSUPPORTED_CODEC') {
    const codecPart = error.codec && /^[\w+-]+$/.test(error.codec) ? '（' + error.codec + '）' : '';
    return '该' + (stage === 'audio' ? '音频' : '视频') + '编码' + codecPart + '当前无法解码';
  }
  if (error instanceof Error && PUBLIC_SOURCE_ERRORS.has(error.message)) return error.message;
  return STAGE_FALLBACK_ERRORS[stage ?? 'shots'];
}

/** 只返回允许公开的诊断，原始磁盘错误中可能含有作品外路径。 */
export function inspectionError(error: unknown, signal: AbortSignal): Error {
  if (signal.aborted) return new Error('素材抽帧已取消');
  if (error instanceof Error && PUBLIC_INSPECTION_ERRORS.has(error.message)) return error;
  return new Error('素材抽帧失败，请检查原件或重试分析');
}

export function isSameAssetRegistration(next: AssetRecord, current: AssetRecord): boolean {
  return (
    next.sha256 === current.sha256 &&
    next.kind === current.kind &&
    next.audioSource === current.audioSource &&
    next.location.path === current.location.path &&
    next.location.kind === current.location.kind
  );
}

/** 缺失的视觉阶段允许单独补算，图片没有镜头质量阶段。 */
export function needsVisualAnalysis(result: AssetUnderstanding) {
  return (
    (result.kind === 'video' && !result.qualityRevision) ||
    (result.kind !== 'audio' && !result.compositionRevision)
  );
}

export function buildDoneAnalysisStatus(
  entry: AnalysisEntry,
  result: AssetUnderstanding,
): AssetAnalysisStatus {
  const warnings: string[] = [];
  if (result.kind !== 'audio') {
    if (result.kind === 'video' && !result.qualityRevision) warnings.push('无法分析画面质量');
    if (!result.compositionRevision) warnings.push(entry.compositionError ?? '无法分析画面构图');
  }
  return {
    status: 'done',
    progress: 1,
    ...(warnings.length > 0 && { error: warnings.join('，') }),
    stage:
      result.kind === 'image'
        ? 'composition'
        : result.audio.hasAudio && result.transcript.status !== 'not_applicable'
          ? 'transcript'
          : 'audio',
    shotCount: result.shots.length,
    transcriptStatus: result.transcript.status,
    segmentCount:
      result.transcript.status === 'done' ? result.transcript.result.segments.length : 0,
  };
}

type RecognitionSummary = ReturnType<SpeechRecognizerPort['summary']>;

export function canStartCloudTranscription(
  entry: AnalysisEntry | undefined,
  config: RecognitionSummary,
): entry is AnalysisEntry {
  return Boolean(
    entry &&
    entry.status.status === 'done' &&
    entry.status.transcriptStatus !== 'transcribing' &&
    entry.result?.audio.hasAudio &&
    ['awaiting_consent', 'failed'].includes(entry.result.transcript.status) &&
    config.configured &&
    config.driver === 'openai_plugin',
  );
}

export function needsAutoTranscript(
  result: AssetUnderstanding,
  config: RecognitionSummary,
): boolean {
  return (
    result.audio.hasAudio &&
    ((result.transcript.status === 'not_configured' && config.configured) ||
      (result.transcript.status === 'awaiting_consent' &&
        (!config.configured || config.driver !== 'openai_plugin')))
  );
}

export function buildFailedAnalysisStatus(
  entry: AnalysisEntry,
  error: unknown,
): AssetAnalysisStatus {
  return {
    ...entry.status,
    status:
      error instanceof MediaAnalysisError && error.code === 'UNSUPPORTED_CODEC'
        ? 'unsupported'
        : 'failed',
    error: publicAnalysisError(error, entry.status.stage),
  };
}

export function isSameDuplicateGroup(
  other: AnalysisEntry,
  entry: AnalysisEntry,
  result: AssetUnderstanding,
): boolean {
  return (
    other !== entry &&
    other.status.status === 'done' &&
    other.result?.sha256 === result.sha256 &&
    other.asset.kind === entry.asset.kind &&
    analysisEligibility(other.asset) === analysisEligibility(entry.asset)
  );
}
