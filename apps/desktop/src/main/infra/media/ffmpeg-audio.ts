/** 音频混音与导出统一采用的采样率（Hz），与渲染层 Web Audio 调度保持一致。 */
export const AUDIO_MIX_SAMPLE_RATE = 48_000;

/** FFmpeg 与 Web Audio 共用扬声器语义：单声道原幅复制、立体声保留，四声道和 5.1 按矩阵折叠。 */
const stereoExpressions = [0, 1]
  .map(
    (ch) =>
      `if(eq(nb_in_channels,4),0.5*(val(${ch})+val(${ch + 2})),val(${ch})+if(eq(nb_in_channels,6),sqrt(0.5)*(val(2)+val(${ch + 4})),0))`,
  )
  .join('|');

export const STEREO_MIX_FILTER = "aeval='" + stereoExpressions + "':c=stereo";
