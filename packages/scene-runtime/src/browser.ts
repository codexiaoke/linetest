/** 浏览器端可编程表面运行时入口（仅在 Electron 渲染进程与离屏导出页加载，Node 侧零 DOM 依赖）。 */
export {
  SurfaceHost,
  type Canvas2DFrameContext,
  type Canvas2DSetupEnv,
  type ComposerOptions,
  type SurfaceAssetLoader,
  type SurfaceRenderOptions,
  type SurfaceSceneAssets,
  type ThreeAddons,
  type ThreeFrameContext,
  type ThreeSetupEnv,
} from './custom-scene/surface-host.js';

export { measureHtmlLayout } from './html-replica/html-measure.js';
