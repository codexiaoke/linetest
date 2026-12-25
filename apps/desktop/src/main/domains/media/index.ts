export { detectRegisteredBeats } from './analysis/asset-analysis-pipeline.js';
export { sampleShotTimestampsSec } from './analysis/asset-analysis-images.js';
export type { VisualNotesPatch } from './analysis/visual-notes.js';
export type { AssetAnalysisServiceOptions } from './analysis/asset-analysis-types.js';
export { GlobalAnalysisCache } from './analysis/asset-analysis-global-cache.js';
export { AssetAnalysisService, initialAnalysisStatus } from './analysis/asset-analysis-service.js';
export {
  ANALYSIS_FORMATS,
  analysisFfmpeg,
  checkAnalysisContainer,
  videoHasAudio,
  withAnalysisSource,
  type AnalysisSourceHost,
} from './analysis/asset-analysis-source.js';
export {
  compositionAudit,
  compositionSnapshot,
  isCompositionIssue,
  prepareLayoutAudit,
  type CompositionSource,
  type PrepareLayoutAuditOptions,
} from './analysis/composition-audit.js';
export {
  ANALYSIS_INPUT_ARGS,
  detectUnsupportedCodecError,
  runFfmpegProcess,
} from './engine/ffmpeg-runner.js';
export { hasCompositionAssets } from './engine/composition-assets.js';
export { MediaAnalysisError } from './engine/types.js';
export {
  placeOverlays,
  placementSummary,
  type PlaceOverlaysOptions,
  type PlacementRequests,
} from './analysis/overlay-placement.js';
export {
  mergePortraitWarnings,
  samplePortraitLayoutWarnings,
  type SamplePortraitLayoutWarningsOptions,
} from './analysis/portrait-layout-audit.js';
export {
  MEDIA_EXTENSIONS,
  fileDigest,
  hashFileHandle,
  ingestAsset,
  ingestGeneratedMedia,
  mediaMime,
  readAssetBytes,
  registeredMediaPath,
  type IngestAssetRequest,
  type IngestGeneratedMediaOptions,
} from './ingest/asset-ingest.js';
export { coverCandidates } from './ingest/cover-candidates.js';
export {
  createMediaProtocolHandler,
  openProxyFileForRead,
  type MediaStreamResolution,
} from './ingest/media-protocol.js';
export {
  ensureVideoProxy,
  readReadyVideoProxy,
  type EnsureVideoProxyOptions,
} from './ingest/proxy-manager.js';
export {
  OffscreenVideoDecoder,
  type DecodeVideoFrameRequest,
} from './ingest/video-frame-extractor.js';
export {
  PROXY_TRANSIENT_RETRY_MS,
  WorkMediaSession,
  type WorkMediaSessionDeps,
  type WorkMediaSessionOptions,
} from './ingest/work-media-session.js';
export {
  decodePortraitVideoFrame,
  portraitMatteSource,
  resolvePortraitMatteFrame,
  resolvePortraitMatteVariant,
  type PortraitMatteFrameInput,
} from './engine/portrait-matte.js';
export type { PortraitMatteVariant } from './engine/portrait-matte-models.js';
