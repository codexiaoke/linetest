export { analyzeAudio } from './audio-analysis.js';
export { detectAudioBeats, detectBeatsFromPcm } from './beat-detection.js';
export { extractShotKeyframes } from './keyframe-extractor.js';
export { detectShots } from './shot-detection.js';
export {
  DEFAULT_KEYFRAME_CONCURRENCY,
  DEFAULT_KEYFRAME_WIDTH_PX,
  DEFAULT_MIN_SHOT_DURATION_TICKS,
  DEFAULT_MIN_SILENCE_SECONDS,
  DEFAULT_SHOT_DETECTION_THRESHOLD,
  DEFAULT_SILENCE_THRESHOLD_DB,
  MediaAnalysisError,
  type AnalyzeAudioOptions,
  type AudioAnalysisResult,
  type DetectShotsOptions,
  type ExtractShotKeyframesOptions,
  type MediaAnalysisErrorCode,
  type Shot,
  type ShotKeyframe,
  type SilenceRange,
} from './types.js';
