/**
 * 预览、离屏与主进程导出共享的音频混音调度入口。
 * 跨进程导出链路直接引用本文件，必须保持全部公开导出名与函数签名不变。
 */
export {
  AUDIO_MIX_SAMPLE_RATE,
  audioSamples,
  audioSourceSamples,
  audioTimelineSamples,
} from '../../shared/model/audio-samples.js';
export {
  gainAmplitude,
  resolveAudioMix,
  scheduleClip,
  type AudioClipTiming,
  type AudioTrackControls,
} from './audio/audio-envelope.js';
export { audioIntervals } from './audio/audio-intervals.js';
