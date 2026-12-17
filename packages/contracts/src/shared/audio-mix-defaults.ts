/** 背景音乐在起音后 40ms 内降至 -10dB，尾音后 160ms 内线性恢复振幅。 */
export const NARRATION_DUCKING = {
  gainDb: -10,
  attackSeconds: 0.04,
  releaseSeconds: 0.16,
} as const;

/** 新创作风格包、粗剪与导演技能共用的音画默认基准（不改变存量作品读取的旧默认值）。 */
export const CREATIVE_AUDIO_DEFAULTS = {
  /** 常规叙事/科普/产品成片底乐默认增益（范围 -11 ~ -13 dB）。 */
  bgmGainDb: -12,
  /** 真人口播与访谈类成片底乐宁轻勿重，默认压低至 -14 dB。 */
  talkingHeadBgmGainDb: -14,
  /** 常规人声闪避深度（范围 -8 ~ -10 dB），避免抽吸泵音。 */
  duckingGainDb: -9,
  /** 多幕转场统一标准时长 0.40 秒（24,000 ticks，落在 0.38–0.45 秒区间）。 */
  transitionDurationTicks: 24_000,
} as const;
