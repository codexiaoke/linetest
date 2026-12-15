/** 背景音乐在起音后 40ms 内降至 -10dB，尾音后 160ms 内线性恢复振幅。 */
export const NARRATION_DUCKING = {
  gainDb: -10,
  attackSeconds: 0.04,
  releaseSeconds: 0.16,
} as const;
