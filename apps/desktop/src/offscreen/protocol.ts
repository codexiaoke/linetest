import type { VoiceWindow } from '@linetest/contracts';
import type { FrameSurface } from '@linetest/scene-runtime';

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
  /** 预先注入作品内已登记的图片或 3D 模型字节，供离屏 Canvas 2D / Three.js 离线读取。 */
  loadSurfaceAsset(assetId: string, mimeType: string, bytesBase64: string): Promise<void>;
  /** 在离屏页内复用持久化 SurfaceHost 渲染单帧 Canvas 2D / Three.js 无损 PNG。 */
  renderSurfaceFrame(surface: FrameSurface, compiledSource: string): Promise<string>;
  /** 仅在无外部 FFmpeg 时将视频素材加载进离屏页解码精确源帧。 */
  loadVideoAsset(assetId: string, mimeType: string, bytesBase64: string): Promise<void>;
  decodeVideoFrame(
    assetId: string,
    seconds: number,
  ): Promise<{ dataUrl: string; widthPx: number; heightPx: number }>;
  encodeMp4WebCodecs(input: {
    widthPx: number;
    heightPx: number;
    fpsNumerator: number;
    fpsDenominator: number;
    totalFrames: number;
    hasAudio: boolean;
    /** 仅启用响度归一化时传入目标 LUFS，离屏页对全片混音 PCM 执行近似计算。 */
    targetLufs?: number;
  }): Promise<void>;
  addAudioClip(clip: AudioMixClip, bytesBase64: string): Promise<void>;
  /** 支持直接传入二进制 PNG 字节（零 base64 往返）或兼容旧调用的 base64 字符串。 */
  addVideoFrame(frameIndex: number, png?: Uint8Array | string): Promise<void>;
  /** 全不透明画布按绝对帧号直接编码。若仍需合成作品底板，返回表面 PNG 且保留当前编码帧号。 */
  addSurfaceVideoFrame(
    frameIndex: number,
    surface: FrameSurface,
    compiledSource: string,
  ): Promise<string | undefined>;
  finishMp4(): Promise<number>;
  readMp4Chunk(offset: number, length: number): string;
}
