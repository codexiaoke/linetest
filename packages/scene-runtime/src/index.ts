export { newsProductOverlayLayout } from './compositor/news-product-layout.js';
export { containerLayout, type ContainerLayout } from './compositor/container-layout.js';
/** 准备阶段接收已校验的原语描述，运行时不持有作品可变状态。 */
export { PrimitiveSceneSchema, type PrimitiveScene } from '@linetest/contracts';
export { prepareWorkScenes, bindHtmlLayouts } from './compositor/prepare.js';
export { evalFrame, type ShutterSample } from './compositor/eval-frame.js';
export { transitionWindow } from '@linetest/contracts';
export {
  composeFrame,
  mergeMediaSources,
  type ComposeFrameInput,
  type ComposedFrame,
} from './compositor/compose-frame.js';
export {
  renderFrameToHtml,
  type MediaFrameImages,
  type SurfaceFrameImages,
} from './compositor/render-html.js';
export { inspectFrameLayout } from './audit/layout-inspector.js';
export { prepareCoverTitle } from './compositor/cover-title.js';
export {
  hashStableSeed,
  sampleEase,
  sampleSpring,
  interpolateClosedPath,
} from './motion/math-sampling.js';
export { createActrigScan, inspectActrigMotion } from './motion/actrig.js';
export {
  MOTION_TOOLKIT,
  applyPose,
  createAudioReactive,
  createDeterministicRng,
  dampedOscillator,
  exchangeSlot,
  fitPose,
  rowOffsets,
  textLineSlots,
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
  type DampedOscillatorOptions,
  type ExchangeSlotOptions,
  type ExchangeSlotState,
  type InterpolateOptions,
  type Pose2D,
  type PreparedAudioEnvelope,
  type RowOffsetsOptions,
  type SceneAudioReactive,
  type SpringConfig,
  type SpringOptions,
  type SpringPreset,
  type SpringPopOptions,
  type SpotlightDimOptions,
  type TextLineSlot,
  type TextLineSlotInput,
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
} from './motion/motion-toolkit.js';
export {
  buildInlineAssetUrl,
  extractInlineMediaRequests,
  inlineMediaImageKey,
  resolveInlineMediaMarkup,
  TRANSPARENT_MEDIA_PLACEHOLDER,
  type InlineAssetUrlOptions,
  type InlineMediaRequest,
} from './core/inline-media.js';
export {
  compileCustomScene,
  compileCustomSceneModule,
  evaluateCustomScene,
  evaluateCustomSceneElements,
  normalizeCustomSceneSvg,
  setCustomSceneFactory,
  validateCustomSceneCode,
  type CompiledCustomSceneModule,
  type CustomSceneContext,
  type CustomSceneElementBox,
  type CustomSceneFactory,
  type CustomSceneResult,
  type CustomSceneSources,
  type HtmlScenePointerContext,
} from './custom-scene/custom-scene.js';
export {
  normalizeCustomSceneHtml,
  type NormalizedSceneHtml,
} from './html-replica/html-sanitizer.js';
export { normalizeSceneCss, type HtmlSceneDiagnostic } from './html-replica/html-css.js';
export {
  evaluateHtmlCustomScene,
  htmlPlaybackLayoutKey,
  evaluateHtmlScenePointerClicks,
  type HtmlSceneContext,
  type HtmlSceneFrame,
  type HtmlSceneRenderContext,
  type HtmlSceneResult,
} from './html-replica/html-scene.js';
export type {
  HtmlSceneClick,
  HtmlSceneHighlight,
  HtmlScenePointerStep,
  HtmlSceneUi,
} from './html-replica/ui-replica.js';
export { freehandOutline } from './primitives/prepare-primitives.js';
export {
  SUBTITLE_OCCUPIED_BOTTOM_RESERVE_RATIOS,
  computeSubtitleOccupiedBounds,
  type SubtitleOccupiedBounds,
  type SubtitleOccupiedBoundsOptions,
} from './subtitles/subtitles.js';
export {
  MIN_SUBTITLE_PAGE_DURATION_TICKS,
  SUBTITLE_MIN_FONT_RATIO,
  SUBTITLE_PAGINATION_LIMITS,
  paginateSubtitle,
  type PaginateSubtitleInput,
  type SubtitlePage,
} from './subtitles/subtitle-pagination.js';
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
} from './core/frame-types.js';

export {
  VECTOR_ICONS,
  VECTOR_ICON_NAMES,
  renderVectorIconSvg,
  drawVectorIconCanvas,
  type VectorIconName,
  type VectorIconSvgOptions,
  type VectorIconCanvasOptions,
} from './core/vector-icons.js';
export {
  DEFAULT_SCENE_PACK_REGISTRY,
  ScenePackRegistry,
  type ScenePackDefinition,
  type ScenePackWidgetContext,
  type ScenePackWidgetRenderer,
} from './packs/scene-packs.js';

export type { HtmlCamera, HtmlLayoutProbe } from './html-replica/html-layout.js';
