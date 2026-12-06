import type { VoiceWindow } from '@linetest/contracts';

/** 音频与画面共用绝对作品时钟。取段和增益区间均已由宿主解析为秒。 */
export interface AudioMixClip {
  startSeconds: number;
  durationSeconds: number;
  sourceStartSeconds: number;
  sourceDurationSeconds: number;
  /** 仅背景音携带已合并的人声绝对区间，裁切或晚入场仍从相同的包络位置播放。 */
  duckWindows?: VoiceWindow[];
  gains: { startSeconds: number; endSeconds: number; gainDb: number }[];
}

/** 每个离屏页只服务一次任务；相同帧省略 PNG 时继续采样已有画布。仅在封装完成后读取成片分块。 */
export interface OffscreenControls {
  renderSceneHtml(html: string, widthPx: number, heightPx: number): Promise<void>;
  encodeMp4WebCodecs(input: {
    widthPx: number;
    heightPx: number;
    fpsNumerator: number;
    fpsDenominator: number;
    totalFrames: number;
    hasAudio: boolean;
  }): Promise<void>;
  addAudioClip(clip: AudioMixClip, bytesBase64: string): Promise<void>;
  addVideoFrame(frameIndex: number, pngBase64?: string): Promise<void>;
  finishMp4(): Promise<number>;
  readMp4Chunk(offset: number, length: number): string;
}
