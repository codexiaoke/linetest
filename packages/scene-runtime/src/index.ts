/** 准备阶段接收已校验的原语描述，运行时不持有作品可变状态。 */
export { PrimitiveSceneSchema, type PrimitiveScene } from '@linetest/contracts';
export { prepareWorkScenes } from './prepare.js';
export { evalFrame } from './eval-frame.js';
export { renderFrameToHtml, type MediaFrameImages } from './render-html.js';
export { inspectFrameLayout } from './layout-inspector.js';
export {
  hashStableSeed,
  sampleEase,
  sampleSpring,
  interpolateClosedPath,
} from './math-sampling.js';
export {
  compileCustomScene,
  evaluateCustomScene,
  sanitizeCustomSceneSvg,
  validateCustomSceneCode,
  type CustomSceneContext,
  type CustomSceneElementBox,
  type CustomSceneResult,
  type CustomSceneSources,
} from './custom-scene.js';
export { freehandOutline } from './prepare-primitives.js';
export type {
  ProjectedWork,
  PreparedWorkScenes,
  PrepareOptions,
  FrameViewport,
  EvaluatedFrame,
  LayoutIssue,
  MediaSource,
  MediaClicks,
} from './frame-types.js';
