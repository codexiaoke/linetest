import type { HtmlLayout, ShotComposition } from '@linetest/contracts';
import type { FrameSurface, HtmlLayoutProbe } from '@linetest/scene-runtime';
import type { AudioClipTiming } from '../renderer/features/preview/audio-schedule.js';

/** 宿主发送的源窗口、累计循环相位与混音参数，离屏端用解码源尾重算闪避。 */
export type AudioMixClip = AudioClipTiming;

/** 离屏页就地挂载 Canvas 2D / Three.js 表面的槽位描述，避免逐帧 PNG 编码与跨进程往返。 */
export interface SurfaceSlotDescriptor {
  readonly clipId: string;
  readonly box: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly surface: FrameSurface;
}

/** 只接受宿主已经校验过的字节，离屏推理不读取磁盘或访问网络。 */
export interface CompositionModels {
  runtime: Uint8Array;
  face: Uint8Array;
  subject: Uint8Array;
  text: Uint8Array;
}

/** 离屏页只持有校验后的运行时和权重，不接收路径或下载地址。 */
export interface PortraitMatteModel {
  readonly runtime: Uint8Array;
  readonly model: Uint8Array;
  readonly variant: 'pphumanseg' | 'modnet';
}

/** 多模型同页时明确指定本帧档位，单模型调用可沿用最近加载的档位。 */
export interface PortraitMatteInput {
  readonly imageBytes: Uint8Array;
  readonly mimeType: string;
  readonly mode: 'foreground' | 'mask';
  readonly variant?: PortraitMatteModel['variant'];
}

/** 每个离屏页只服务一次任务；相同帧省略 PNG 时继续采样已有画布。仅在封装完成后读取成片分块。 */
export interface OffscreenControls {
  /** 测量已净化的静态界面，不改动当前成片。 */
  measureHtmlLayout(probe: HtmlLayoutProbe): Promise<HtmlLayout>;
  loadPortraitMatteModel(input: PortraitMatteModel): void;
  computePortraitMatte(
    input: PortraitMatteInput,
  ): Promise<{ pngBytes: Uint8Array; widthPx: number; heightPx: number }>;
  loadCompositionModels(models: CompositionModels): void;
  detectComposition(jpeg: Uint8Array): Promise<ShotComposition>;
  renderSceneHtml(html: string, widthPx: number, heightPx: number): Promise<void>;
  /** 预先缓存在主进程编译好的自定义画面源码，避免逐帧重复通过 IPC 发送大段源码。 */
  loadCompiledScene(path: string, compiledSource: string): Promise<void>;
  /**
   * 阶段 1 不更新成片像素。预解码图片、加载字体、准备矢量绘制记录或离屏表面，检测与已提交画面的差异。
   * 返回 `true` 表示画面有变化且已准备好同步提交；返回 `false` 表示外层 HTML 与全部表面逐像素完全一致，调用方可安全复用上一帧位图。
   */
  prepareSceneFrame(
    html: string,
    widthPx: number,
    heightPx: number,
    surfaces?: readonly SurfaceSlotDescriptor[],
  ): Promise<boolean>;
  /**
   * 阶段 2（纯同步原子提交）：将 `prepareSceneFrame` 暂存的 DOM 与表面画布在单次同步轮次内写入 `#scene`，
   * 无任何异步等待，供主进程在调用前精准挂接 `paint` 事件同步屏障。
   */
  commitPreparedScene(): void;
  /**
   * 渲染帧 HTML 并在离屏页内直接把 SurfaceHost 画布绘制到对应槽位，零 PNG 往返。
   * 返回 `true` 表示画面有变化并已提交 DOM/画布；返回 `false` 表示外层 HTML 与全部表面逐像素完全一致，调用方可安全复用上一帧原始位图。
   */
  renderSceneWithSurfaces(
    html: string,
    widthPx: number,
    heightPx: number,
    surfaces: readonly SurfaceSlotDescriptor[],
    waitForPaint?: boolean,
  ): Promise<boolean>;
  /** 解码宿主已核验的图片，返回原图像素尺寸和长边不超过 2000 像素的 JPEG。 */
  inspectImage(bytes: Uint8Array): Promise<{ width: number; height: number; data: string }>;
  /** 预先注入作品内已登记的图片或 3D 模型字节，供离屏 Canvas 2D / Three.js 离线读取。 */
  loadSurfaceAsset(assetId: string, mimeType: string, bytesBase64: string): Promise<void>;
  /** 在离屏页内复用持久化 SurfaceHost 渲染单帧 Canvas 2D / Three.js 无损 PNG。 */
  renderSurfaceFrame(surface: FrameSurface, compiledSource: string): Promise<string>;
  /** 将完整骨架扫描留在离屏页，避免逐帧求解阻塞桌面主进程。 */
  inspectActrigScene(
    surface: FrameSurface,
    compiledSource: string,
  ): Promise<{ code: string; message: string }[]>;
  /** 抽帧需同时返回前镜是否回退到末帧，供导演定位越界的画面代码。 */
  inspectTransitionSurface(
    surface: FrameSurface,
    compiledSource: string,
  ): Promise<{ image: string; fallback: boolean }>;
  /** 仅在无外部 FFmpeg 时将视频素材加载进离屏页解码精确源帧。 */
  loadVideoAsset(assetId: string, mimeType: string, bytesBase64: string): Promise<void>;
  decodeVideoFrame(
    assetId: string,
    seconds: number,
  ): Promise<{ dataUrl: string; widthPx: number; heightPx: number }>;
  encodeMp4WebCodecs(input: {
    /** 小体积只调整视频编码质量，音频仍按原混音输出。 */
    compact?: boolean;
    widthPx: number;
    heightPx: number;
    fpsNumerator: number;
    fpsDenominator: number;
    totalFrames: number;
    hasAudio: boolean;
    /** 人声闪避目标增益（dB），0 表示关闭。 */
    duckGainDb: number;
    /** 仅启用响度归一化时传入目标 LUFS，离屏页对全片混音 PCM 执行近似计算。 */
    targetLufs?: number;
  }): Promise<void>;
  /** 宿主顺序传输同一源的二进制块，最后一块到达后完成解码并按本次导出的编号缓存。 */
  loadAudioSourceChunk(sourceId: number, totalBytes: number, bytes: Uint8Array): Promise<void>;
  /** 多段旁白可以分别取样同一个已解码音频源。 */
  addAudioClip(clip: AudioMixClip, sourceId: number): Promise<void>;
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
