/**
 * 导出域内部共享桥接模块：集中转发离屏协议与预览音频排程符号，
 * 避免 `video/`、`rasterizer/` 子目录跨越 4 层相对路径导入。
 */
export type {
  AudioMixClip,
  OffscreenControls,
  SurfaceSlotDescriptor,
} from '../../../offscreen/protocol.js';
export {
  AUDIO_MIX_SAMPLE_RATE,
  audioIntervals,
  audioSamples,
  audioSourceSamples,
  audioTimelineSamples,
  gainAmplitude,
  resolveAudioMix,
} from '../../../renderer/features/preview/audio-schedule.js';
