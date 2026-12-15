/**
 * 音视频成片导出统一入口（门面模块）：保留全部既有具名导出，避免破坏外部调用方与单测路径。
 */
export { verifyFfmpegLicenseBanner } from '../../infra/media/ffmpeg-license.js';
export type { ExportTimingReport } from './export-timing.js';
export {
  audioArgs,
  audioInputs,
  planAudioInputs,
  sliceAudioInputsForWindow,
  STEREO_MIX_FILTER,
  uploadAudioClips,
} from './video/audio-mix-args.js';
export {
  buildFfmpegEncodeArgs,
  buildFfmpegVideoInputArgs,
  resolveVideoEncoderArgs,
} from './video/ffmpeg-encode.js';
export { exportWorkToMp4 } from './video/media-exporter.js';
export type {
  AudioInput,
  AudioInputsOptions,
  BuildFfmpegEncodeArgsInput,
  ExportWorkToMp4Options,
  FfmpegVideoPipeFormat,
} from './video/types.js';
