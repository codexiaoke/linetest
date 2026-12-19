import type { FrameViewport } from '@linetest/scene-runtime';
import type { FrameInspectionIssue } from '../../../infra/ports.js';
import type { VerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';
import type { CutExport } from '../cut-export.js';
import type { OffscreenControls, SurfaceSlotDescriptor } from '../export-bridge.js';
import type { ExportTimingRecorder } from '../export-timing.js';
import type { OverlayExport } from '../overlay-export.js';

export type InspectionIssues = FrameInspectionIssue[];

export type CallPage = <K extends keyof OffscreenControls>(
  method: K,
  ...args: Parameters<OffscreenControls[K]>
) => Promise<Awaited<ReturnType<OffscreenControls[K]>>>;

/** 原始 BGRA 抓帧返回值：区分真实重绘与表面逐像素一致时的位图复用。 */
export interface RawCaptureResult {
  readonly bytes: Buffer;
  readonly reused: boolean;
}

/** 一个任务独占一个固定视口；销毁须同步且可重复。注入光栅化器时无需加载 Electron。 */
export interface FrameRasterizer {
  /** 编码器只接收 PNG 时，在快门平均后才转换为直通 alpha。 */
  bitmapToPng?(bytes: Buffer): Buffer;
  pngToBitmap?(png: Buffer): Buffer;
  capture(html: string): Promise<Buffer>;
  /** 可选原始 BGRA 像素抓帧接口，支持同时在离屏页内直接挂载 Canvas 2D / Three.js 表面槽位。 */
  captureRaw?(
    html: string,
    surfaces?: readonly SurfaceSlotDescriptor[],
  ): Promise<Buffer | RawCaptureResult>;
  callPage?: CallPage;
  dispose(): void;
}

/** 创建窗口后即可返回，资源加载由 capture / callPage 等待，以便取消加载中的窗口。 */
export type RasterizerFactory = (
  viewport: FrameViewport,
  signal: AbortSignal,
  timing?: ExportTimingRecorder,
) => FrameRasterizer | Promise<FrameRasterizer>;

/** `withRasterizer` 可选参数：允许注入测试光栅化器与阶段计时器。 */
export interface WithRasterizerOptions {
  readonly factory?: RasterizerFactory | undefined;
  readonly timing?: ExportTimingRecorder | undefined;
}

/** `prepareOffscreenFrames` 可选参数：集中收口目录、外部素材授权、暂存源码及包装/精华版上下文。 */
export interface PrepareOffscreenFramesOptions {
  readonly directory?: string | undefined;
  readonly allowExternal?: boolean | undefined;
  readonly ffmpeg?: VerifiedFfmpeg | undefined;
  readonly stagedSources?: ReadonlyMap<string, string> | undefined;
  readonly timing?: ExportTimingRecorder | undefined;
  readonly overlay?: OverlayExport | undefined;
  readonly cut?: CutExport | undefined;
}
