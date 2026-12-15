/**
 * 离屏光栅化与抽帧统一入口（门面模块）：
 * 加载时自动经 `electron-rasterizer` 注册 `registerRasterizerRunner`，确保构图检测等下游端口就绪。
 */
export { buildContactSheetHtml, encodeInspectionImage } from './rasterizer/contact-sheet.js';
export { destroyOffscreenWindows, withRasterizer } from './rasterizer/electron-rasterizer.js';
export { OffscreenFrameInspector } from './rasterizer/frame-inspector.js';
export { prepareOffscreenFrames } from './rasterizer/frame-loader.js';
export type {
  FrameRasterizer,
  PrepareOffscreenFramesOptions,
  RasterizerFactory,
  RawCaptureResult,
  WithRasterizerOptions,
} from './rasterizer/types.js';
