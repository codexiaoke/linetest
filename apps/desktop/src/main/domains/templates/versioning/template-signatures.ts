/**
 * 内置场景模板的历史无标记源码结构特征与路径启发式识别器。
 * 原理模板均要求同时存在原理共享底座特征与该模板独有标识符，避免与普通手写 Canvas 冲突。
 */

import { SCENE_TEMPLATE_IDS, type SceneTemplateId } from '@linetest/contracts';

/** 检测源码是否包含原理模板共享绘图底座标识。 */
export function hasPrinciplePrelude(source: string): boolean {
  return (
    source.includes('// === Linetest 原理模板共享底座') ||
    (source.includes('__pDeriveTheme') &&
      source.includes('__pLayout') &&
      source.includes('__pBeatProgress'))
  );
}

/** 各内置模板在历史无标记版本中的结构特征识别器。 */
export const TEMPLATE_BODY_MATCHERS: Readonly<
  Record<SceneTemplateId, (source: string) => boolean>
> = {
  overlay_news_bug: (src) =>
    src.includes("const id = 'overlay_news_bug'") && src.includes('function newsProductLayout('),
  overlay_news_ticker: (src) =>
    src.includes("const id = 'overlay_news_ticker'") && src.includes('function newsProductLayout('),
  overlay_quote_card: (src) =>
    src.includes("const id = 'overlay_quote_card'") && src.includes('function newsProductLayout('),
  overlay_part_callout: (src) =>
    src.includes("const id = 'overlay_part_callout'") &&
    src.includes('function newsProductLayout('),
  overlay_spec_card: (src) =>
    src.includes("const id = 'overlay_spec_card'") && src.includes('function newsProductLayout('),
  overlay_price_tag: (src) =>
    src.includes("const id = 'overlay_price_tag'") && src.includes('function newsProductLayout('),
  overlay_phone_mockup: (src) =>
    src.includes("const id = 'overlay_phone_mockup'") && src.includes('function screenBoxes('),
  overlay_laptop_mockup: (src) =>
    src.includes("const id = 'overlay_laptop_mockup'") && src.includes('function screenBoxes('),
  overlay_split_screen: (src) =>
    src.includes("const id = 'overlay_split_screen'") && src.includes('function screenBoxes('),
  overlay_picture_in_picture: (src) =>
    src.includes("const id = 'overlay_picture_in_picture'") &&
    src.includes('function screenBoxes('),
  overlay_keyword_pop: (src) =>
    src.includes("id: 'overlay_keyword_pop'") && src.includes('props.keyword'),
  overlay_talking_callout: (src) =>
    src.includes("id: 'overlay_talking_callout'") && src.includes('props.points.forEach'),
  overlay_vlog_title: (src) =>
    src.includes("id: 'overlay_vlog_title'") && src.includes('function drawVlogTitle('),
  overlay_location_stamp: (src) =>
    src.includes("id: 'overlay_location_stamp'") && src.includes('function drawLocationStamp('),
  overlay_letterbox_caption: (src) =>
    src.includes("id: 'letterbox-bottom'") && src.includes('function letterboxLayout('),
  overlay_camera_rec: (src) =>
    src.includes("id: 'camera-rec-'") && src.includes('function cameraLayout('),
  overlay_polaroid_note: (src) =>
    src.includes("id: 'overlay_polaroid_note'") && src.includes('function drawPolaroidNote('),
  overlay_chapter_card: (src) =>
    src.includes("id: 'overlay_chapter_card'") && src.includes('function drawChapterCard('),
  principle_token_stream: (src) =>
    hasPrinciplePrelude(src) &&
    (src.includes("'Token 序列流水线'") ||
      (src.includes('props.tokens') &&
        src.includes('props.producer') &&
        src.includes('firstRejectedIdx'))),
  principle_formula_stage: (src) =>
    hasPrinciplePrelude(src) &&
    (src.includes("'公式推演舞台'") ||
      (src.includes('props.terms') &&
        src.includes('lhsStepIdx') &&
        src.includes('firstTermStepIdx'))),
  principle_matrix_grid: (src) =>
    hasPrinciplePrelude(src) &&
    (src.includes('__pMatrixCharMap') ||
      (src.includes('props.rows') && src.includes('props.cols') && src.includes('props.cells'))),
  principle_distribution_compare: (src) =>
    hasPrinciplePrelude(src) &&
    (src.includes('__pDistContrastInk') ||
      (src.includes('props.categories') &&
        src.includes('props.series') &&
        src.includes('props.residual'))),
  principle_param_sweep: (src) =>
    hasPrinciplePrelude(src) &&
    (src.includes('__pSweepDist') ||
      ((src.includes('props.curves') || src.includes('props.series')) &&
        src.includes('props.xAxis') &&
        src.includes('props.yAxis'))),
  principle_timeline_bars: (src) =>
    hasPrinciplePrelude(src) &&
    (src.includes('__pTlNiceTicks') ||
      (src.includes('props.lanes') &&
        (src.includes('props.compareLanes') || src.includes('props.compare')))),
  three_hero_stage: (src) =>
    src.includes("env.motion.createRng('hero-stars')") && src.includes('RoundedBoxGeometry'),
  canvas_blueprint_orbit: (src) =>
    src.includes('motion.project3D(x, y, z, projection)') && src.includes('const equator ='),
  canvas_corkboard_stage: (src) =>
    src.includes('props.leftLabel') &&
    src.includes('props.rightLabel') &&
    src.includes('props.tilt') &&
    src.includes('drawPan('),
  canvas_wish_pond_stage: (src) => src.includes("motion.createRng('wish-pond-stars')"),
  canvas_chapter_title: (src) =>
    src.includes("props.eyebrow ?? 'CHAPTER 01'") && src.includes("props.title ?? '核心原理解析'"),
  canvas_metric_hero: (src) =>
    src.includes('props.beforeLabel') &&
    src.includes('props.afterLabel') &&
    src.includes('props.deltaBadge'),
  canvas_flow_pipeline: (src) =>
    src.includes("props.title ?? '系统数据流转架构'") &&
    src.includes('props.nodes') &&
    src.includes('activeWave'),
};

/** 从场景文件名反推可能的内置模板 ID。 */
export function templateIdFromScenePath(scenePath: string): SceneTemplateId | undefined {
  const baseName = scenePath.split('/').at(-1) ?? '';
  for (const id of SCENE_TEMPLATE_IDS) {
    if (baseName.startsWith(`${id}-`) || baseName === `${id}.ts` || baseName === `${id}.tsx`) {
      return id;
    }
  }
  return undefined;
}

/** 检测文件名是否符合旧版模板命名模式（用于保守归入 unidentified 而非误跳过）。 */
export function looksLikeTemplatePath(scenePath: string): boolean {
  const baseName = scenePath.split('/').at(-1) ?? '';
  return /^(?:principle_|three_hero_stage|canvas_)/.test(baseName);
}
