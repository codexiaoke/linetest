import type { WorkAudioMixConfig } from './work.js';

/** 人声区间与预览、导出共享同一条绝对作品时钟，单位为秒。 */
export interface VoiceWindow {
  startSeconds: number;
  endSeconds: number;
}

/** 背景音乐在起音后 40ms 内降至 -10dB，尾音后 160ms 内线性恢复振幅。 */
export const NARRATION_DUCKING = {
  gainDb: -10,
  attackSeconds: 0.04,
  releaseSeconds: 0.16,
} as const;

/** 返回音乐闪避的目标增益（dB），关闭时使用 0 dB，旧作品沿用既有默认值。 */
export function effectiveDuckGainDb(audioMix?: WorkAudioMixConfig): number {
  return audioMix?.duckingEnabled === false
    ? 0
    : (audioMix?.duckingGainDb ?? NARRATION_DUCKING.gainDb);
}

/** 合并重叠发声及短于释放时间的句间停顿，防止多个人声重复衰减同一段背景乐。 */
export function narrationDuckWindows(voices: readonly VoiceWindow[]): VoiceWindow[] {
  const windows: VoiceWindow[] = [];
  for (const voice of [...voices].sort((a, b) => a.startSeconds - b.startSeconds)) {
    if (voice.endSeconds <= voice.startSeconds) continue;
    const previous = windows.at(-1);
    if (previous && voice.startSeconds <= previous.endSeconds + NARRATION_DUCKING.releaseSeconds)
      previous.endSeconds = Math.max(previous.endSeconds, voice.endSeconds);
    else windows.push({ ...voice });
  }
  return windows;
}
