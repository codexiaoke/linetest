export { newsProductOverlayLayout } from './news-product-layout.js';
export { containerLayout, type ContainerLayout } from './container-layout.js';
/** 准备阶段接收已校验的原语描述，运行时不持有作品可变状态。 */
export { PrimitiveSceneSchema, type PrimitiveScene } from '@linetest/contracts';
export { prepareWorkScenes, bindHtmlLayouts } from './prepare.js';
export { evalFrame } from './eval-frame.js';
export {
  composeFrame,
  mergeMediaSources,
  type ComposeFrameInput,
  type ComposedFrame,
} from './compose-frame.js';
export {
  renderFrameToHtml,
  type MediaFrameImages,
  type SurfaceFrameImages,
} from './render-html.js';
export { inspectFrameLayout } from './layout-inspector.js';
export { prepareCoverTitle } from './cover-title.js';
export {
  hashStableSeed,
  sampleEase,
  sampleSpring,
  interpolateClosedPath,
} from './math-sampling.js';
export {
  MOTION_TOOLKIT,
  createDeterministicRng,
  valueNoise2D,
  fbm2D,
  hexToRgb,
  withAlpha,
  mixHex,
  project3D,
  sampleKeyframes,
  sampleCamera2D,
  cameraSequence,
  springPop,
  spotlightDim,
  stagger,
  type CameraKeyframe,
  type CameraPosition,
  type SpringPopOptions,
  type SpotlightDimOptions,
  sampleSquashStretch,
  samplePointerPath,
  type Camera2DKeyframe,
  type Camera2DState,
  type DeterministicRng,
  type MotionEaseName,
  type MotionToolkit,
  type PointerState,
  type PointerStep,
  type Project3DOptions,
  type ScalarKeyframe,
  type SquashStretchState,
} from './motion-toolkit.js';
export {
  compileCustomScene,
  compileCustomSceneModule,
  evaluateCustomScene,
  evaluateCustomSceneElements,
  sanitizeCustomSceneSvg,
  validateCustomSceneCode,
  type CompiledCustomSceneModule,
  type CustomSceneContext,
  type CustomSceneElementBox,
  type CustomSceneResult,
  type CustomSceneSources,
  type HtmlScenePointerContext,
} from './custom-scene.js';
export { sanitizeCustomSceneHtml, type SanitizedSceneHtml } from './html-sanitizer.js';
export type { HtmlSceneDiagnostic } from './html-css.js';
export {
  evaluateHtmlCustomScene,
  evaluateHtmlScenePointerClicks,
  type HtmlSceneContext,
  type HtmlSceneFrame,
  type HtmlSceneRenderContext,
  type HtmlSceneResult,
} from './html-scene.js';
export type {
  HtmlSceneClick,
  HtmlSceneHighlight,
  HtmlScenePointerStep,
  HtmlSceneUi,
} from './ui-replica.js';
export { freehandOutline } from './prepare-primitives.js';
export {
  SUBTITLE_OCCUPIED_BOTTOM_RESERVE_RATIOS,
  computeSubtitleOccupiedBounds,
  type SubtitleOccupiedBounds,
  type SubtitleOccupiedBoundsOptions,
} from './subtitles.js';
export {
  MIN_SUBTITLE_PAGE_DURATION_TICKS,
  SUBTITLE_MIN_FONT_RATIO,
  SUBTITLE_PAGINATION_LIMITS,
  paginateSubtitle,
  type PaginateSubtitleInput,
  type SubtitlePage,
} from './subtitle-pagination.js';
export type {
  ProjectedWork,
  PreparedWorkScenes,
  PrepareOptions,
  FrameViewport,
  FrameSurface,
  EvaluatedFrame,
  LayoutIssue,
  MediaSource,
  MediaClicks,
} from './frame-types.js';

export {
  VECTOR_ICONS,
  VECTOR_ICON_NAMES,
  renderVectorIconSvg,
  drawVectorIconCanvas,
  type VectorIconName,
  type VectorIconSvgOptions,
  type VectorIconCanvasOptions,
} from './vector-icons.js';
export {
  DEFAULT_SCENE_PACK_REGISTRY,
  ScenePackRegistry,
  type ScenePackDefinition,
  type ScenePackWidgetContext,
  type ScenePackWidgetRenderer,
} from './scene-packs.js';

export type { HtmlCamera, HtmlLayoutProbe } from './html-layout.js';
