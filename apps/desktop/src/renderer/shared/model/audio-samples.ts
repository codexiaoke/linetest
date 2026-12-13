/** 三条管线都在 48 kHz 的采样网格上定位源入点、源出点和循环相位。 */
export const AUDIO_MIX_SAMPLE_RATE = 48_000;

/** 将秒数换算成混音采样索引。未指定源末端时保留 Infinity。 */
export function audioSamples(seconds: number) {
  return Math.round(seconds * AUDIO_MIX_SAMPLE_RATE);
}

/** 非循环原声把源零点投到时间轴采样网格，切分两侧始终使用同一整数偏移。
 * 循环读指针独立于时间轴，循环边界仍按素材自身的网格定位。解码 EOF 是硬上限。 */
export function audioSourceSamples(
  clip: {
    startSeconds: number;
    sourceStartSeconds: number;
    sourceDurationSeconds: number;
    loop?: boolean;
  },
  decodedDuration = Infinity,
) {
  const origin = clip.loop ? 0 : clip.startSeconds - clip.sourceStartSeconds;
  const first = clip.loop ? clip.sourceStartSeconds : clip.startSeconds;
  const zero = audioSamples(origin);
  const start = audioSamples(first) - zero;
  const end = Math.min(
    audioSamples(first + clip.sourceDurationSeconds) - zero,
    audioSamples(decodedDuration),
  );
  return { start, length: Math.max(0, end - start) };
}

/** 先换算绝对边界再相减，避免切点落在样本之间时两个片段各自舍入而漏播或重播。 */
export function audioTimelineSamples(clip: {
  startSeconds: number;
  durationSeconds: number;
  loopOffsetSeconds?: number;
}) {
  const start = audioSamples(clip.startSeconds);
  const end = audioSamples(clip.startSeconds + clip.durationSeconds);
  const origin = audioSamples(clip.startSeconds - (clip.loopOffsetSeconds ?? 0));
  return { start, end, phase: start - origin };
}
