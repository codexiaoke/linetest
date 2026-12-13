/**
 * 场景模板运行时版本检测、旧版无标记源码可靠识别与全片落后模板扫描模块。
 *
 * 识别优先级与安全原则：
 * 1. 源码首行 `// @linetest-template <templateId>@<runtimeVersion>` 为权威版本标记；
 * 2. 无标记的旧作品源码视为「版本未知、可刷新」，但必须经 `payload.templateId` 或各内置模板的
 *    结构特征可靠识别出唯一模板 ID，绝不误伤手写 `propose_custom_scene` 画面；
 * 3. 疑似模板来源却无法可靠唯一识别（如特征冲突、未知模板标识、已大幅手改）的片段归入
 *    `unidentified`，由调用方原样上报，绝不盲目覆盖。
 */

import {
  isSceneTemplateId,
  parseSceneTemplateHeader,
  SCENE_TEMPLATE_IDS,
  SCENE_TEMPLATE_RUNTIME_VERSION,
  type Clip,
  type CustomScene,
  type SceneTemplateId,
  type WorkDocument,
} from '@linetest/contracts';
import { loadRawCustomScene } from './custom-scene-compiler.js';

/** 单个自定义画面源码的模板归属与运行时版本检测结果。 */
export type SceneTemplateInspection =
  | {
      readonly status: 'current';
      readonly templateId: SceneTemplateId;
      readonly runtimeVersion: number;
    }
  | {
      readonly status: 'outdated';
      readonly templateId: SceneTemplateId;
      /** 旧版无头部标记源码的版本号记为 `null`（版本未知、可刷新）。 */
      readonly runtimeVersion: number | null;
      readonly detectedBy: 'header' | 'payload' | 'legacy_signature';
    }
  | {
      readonly status: 'unidentified';
      readonly reason: string;
    }
  | {
      readonly status: 'not_template';
    };

/** 全片扫描发现的可刷新落后模板片段。 */
export interface OutdatedTemplateClip {
  readonly clipId: string;
  readonly clipTitle: string;
  readonly clip: Clip;
  readonly payload: CustomScene;
  readonly templateId: SceneTemplateId;
  readonly runtimeVersion: number | null;
  readonly detectedBy: 'header' | 'payload' | 'legacy_signature';
}

/** 全片扫描发现的已是最新版本的模板片段。 */
export interface CurrentTemplateClip {
  readonly clipId: string;
  readonly clipTitle: string;
  readonly templateId: SceneTemplateId;
  readonly runtimeVersion: number;
}

/** 全片扫描发现的疑似模板但无法可靠识别的片段。 */
export interface UnidentifiedTemplateClip {
  readonly clipId: string;
  readonly clipTitle: string;
  readonly path: string;
  readonly reason: string;
}

/** 全片扫描发现的缺失源码或非模板片段记录（主要用于 `clipIds` 显式点名时的跳过反馈）。 */
export interface NonTemplateClipRecord {
  readonly clipId: string;
  readonly clipTitle: string;
}

/** 全片扫描发现的源码不可读片段记录。 */
export interface MissingTemplateSourceClip {
  readonly clipId: string;
  readonly clipTitle: string;
  readonly path: string;
  readonly reason: string;
}

/** 全片模板版本体检结果。 */
export interface WorkSceneTemplateAudit {
  readonly currentRuntimeVersion: number;
  readonly outdated: readonly OutdatedTemplateClip[];
  readonly current: readonly CurrentTemplateClip[];
  readonly unidentified: readonly UnidentifiedTemplateClip[];
  readonly notTemplate: readonly NonTemplateClipRecord[];
  readonly missingSource: readonly MissingTemplateSourceClip[];
}

function hasPrinciplePrelude(source: string): boolean {
  return (
    source.includes('// === Linetest 原理模板共享底座') ||
    (source.includes('__pDeriveTheme') &&
      source.includes('__pLayout') &&
      source.includes('__pBeatProgress'))
  );
}

/**
 * 各内置模板在历史无标记版本中的结构特征识别器。
 * 原理模板均要求同时存在原理共享底座特征与该模板独有标识符，避免与普通手写 Canvas 冲突。
 */
const TEMPLATE_BODY_MATCHERS: Readonly<Record<SceneTemplateId, (source: string) => boolean>> = {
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
      (src.includes('props.curves') && src.includes('props.xAxis') && src.includes('props.yAxis'))),
  principle_timeline_bars: (src) =>
    hasPrinciplePrelude(src) &&
    (src.includes('__pTlNiceTicks') ||
      (src.includes('props.lanes') && src.includes('props.compareLanes'))),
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

function templateIdFromScenePath(scenePath: string): SceneTemplateId | undefined {
  const baseName = scenePath.split('/').at(-1) ?? '';
  for (const id of SCENE_TEMPLATE_IDS) {
    if (baseName.startsWith(`${id}-`) || baseName === `${id}.ts` || baseName === `${id}.tsx`) {
      return id;
    }
  }
  return undefined;
}

function looksLikeTemplatePath(scenePath: string): boolean {
  const baseName = scenePath.split('/').at(-1) ?? '';
  return /^(?:principle_|three_hero_stage|canvas_)/.test(baseName);
}

/**
 * 检查单个 `custom_scene` 候选源码的模板归属与运行时版本状态。
 * - 已带 `@linetest-template <id>@<version>` 头部时直接按版本号与当前常量比对；
 * - 无头部标记时通过 `payload.templateId` 与源码特征做交叉校验，确保旧版模板可识别且不误伤手写画面。
 */
export function inspectSceneTemplateSource(
  payload: Pick<CustomScene, 'path' | 'templateId'>,
  rawSource: string,
): SceneTemplateInspection {
  const header = parseSceneTemplateHeader(rawSource);
  if (header !== null) {
    if (!isSceneTemplateId(header.templateId)) {
      return {
        status: 'unidentified',
        reason: `源码头部声明了未知模板标识「${header.templateId}」`,
      };
    }
    if (payload.templateId !== undefined && payload.templateId !== header.templateId) {
      return {
        status: 'unidentified',
        reason: `候选元数据模板标识（${payload.templateId}）与源码头部标记（${header.templateId}）不一致`,
      };
    }
    if (header.runtimeVersion < SCENE_TEMPLATE_RUNTIME_VERSION) {
      return {
        status: 'outdated',
        templateId: header.templateId,
        runtimeVersion: header.runtimeVersion,
        detectedBy: 'header',
      };
    }
    return {
      status: 'current',
      templateId: header.templateId,
      runtimeVersion: header.runtimeVersion,
    };
  }

  // 无头部版本标记：区分为旧版物化模板、疑似但不可靠模板、或纯手写自定义画面。
  const idFromPayload = payload.templateId;
  const idFromPath = templateIdFromScenePath(payload.path);
  const matchedBodyIds = SCENE_TEMPLATE_IDS.filter((id) => TEMPLATE_BODY_MATCHERS[id](rawSource));
  const preludeDetected = hasPrinciplePrelude(rawSource);
  const pathLooksTemplate = idFromPath !== undefined || looksLikeTemplatePath(payload.path);

  if (
    idFromPayload === undefined &&
    !preludeDetected &&
    !pathLooksTemplate &&
    matchedBodyIds.length === 0
  ) {
    return { status: 'not_template' };
  }

  if (idFromPayload !== undefined) {
    if (matchedBodyIds.length > 0 && !matchedBodyIds.includes(idFromPayload)) {
      return {
        status: 'unidentified',
        reason: `候选元数据模板标识（${idFromPayload}）与源码结构特征（${matchedBodyIds.join('、')}）不一致`,
      };
    }
    return {
      status: 'outdated',
      templateId: idFromPayload,
      runtimeVersion: null,
      detectedBy: 'payload',
    };
  }

  if (matchedBodyIds.length === 1) {
    const matched = matchedBodyIds[0];
    if (matched !== undefined) {
      if (idFromPath !== undefined && idFromPath !== matched) {
        return {
          status: 'unidentified',
          reason: `文件名前缀（${idFromPath}）与源码结构特征（${matched}）冲突，请人工核对`,
        };
      }
      return {
        status: 'outdated',
        templateId: matched,
        runtimeVersion: null,
        detectedBy: 'legacy_signature',
      };
    }
  }

  if (matchedBodyIds.length > 1) {
    if (idFromPath !== undefined && matchedBodyIds.includes(idFromPath)) {
      return {
        status: 'outdated',
        templateId: idFromPath,
        runtimeVersion: null,
        detectedBy: 'legacy_signature',
      };
    }
    return {
      status: 'unidentified',
      reason: `源码同时命中多个模板特征（${matchedBodyIds.join('、')}），无法唯一确认模板标识`,
    };
  }

  return {
    status: 'unidentified',
    reason: '疑似旧版模板源码，但缺少版本标记且未能可靠匹配任一内置模板结构特征',
  };
}

/**
 * 扫描作品中各片段当前采用的模板源码，区分最新、落后可刷新、无法识别与源码缺失。
 * 当提供 `stagedSources`（如待审修改卡投影抽帧）时优先读取暂存源码，避免误读旧磁盘文件。
 */
export function auditWorkSceneTemplates(
  work: WorkDocument,
  directory: string,
  options: {
    readonly stagedSources?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
    readonly clipIds?: readonly string[];
  } = {},
): WorkSceneTemplateAudit {
  const allClips = work.tracks.flatMap((track) => track.clips);
  const clipById = new Map(allClips.map((clip) => [clip.id, clip] as const));

  let targetClips: readonly Clip[];
  if (options.clipIds !== undefined) {
    const unique: Clip[] = [];
    const seen = new Set<string>();
    for (const id of options.clipIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      const found = clipById.get(id);
      if (!found) throw new Error('找不到目标片段：' + id);
      unique.push(found);
    }
    targetClips = unique;
  } else {
    targetClips = allClips;
  }

  const outdated: OutdatedTemplateClip[] = [];
  const current: CurrentTemplateClip[] = [];
  const unidentified: UnidentifiedTemplateClip[] = [];
  const notTemplate: NonTemplateClipRecord[] = [];
  const missingSource: MissingTemplateSourceClip[] = [];

  for (const clip of targetClips) {
    const activeTake = clip.takes.find((take) => take.id === clip.activeTakeId);
    const payload = activeTake?.payload;
    if (!payload || payload.kind !== 'custom_scene') {
      if (options.clipIds !== undefined) {
        notTemplate.push({ clipId: clip.id, clipTitle: clip.title });
      }
      continue;
    }

    let rawSource: string;
    const staged =
      options.stagedSources instanceof Map
        ? options.stagedSources.get(payload.path)
        : options.stagedSources !== undefined
          ? (options.stagedSources as Readonly<Record<string, string>>)[payload.path]
          : undefined;
    if (staged !== undefined) {
      rawSource = staged;
    } else {
      try {
        rawSource = loadRawCustomScene(directory, payload.path);
      } catch (error) {
        missingSource.push({
          clipId: clip.id,
          clipTitle: clip.title,
          path: payload.path,
          reason: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
    }

    const result = inspectSceneTemplateSource(payload, rawSource);
    switch (result.status) {
      case 'current':
        current.push({
          clipId: clip.id,
          clipTitle: clip.title,
          templateId: result.templateId,
          runtimeVersion: result.runtimeVersion,
        });
        break;
      case 'outdated':
        outdated.push({
          clipId: clip.id,
          clipTitle: clip.title,
          clip,
          payload,
          templateId: result.templateId,
          runtimeVersion: result.runtimeVersion,
          detectedBy: result.detectedBy,
        });
        break;
      case 'unidentified':
        unidentified.push({
          clipId: clip.id,
          clipTitle: clip.title,
          path: payload.path,
          reason: result.reason,
        });
        break;
      case 'not_template':
        if (options.clipIds !== undefined) {
          notTemplate.push({ clipId: clip.id, clipTitle: clip.title });
        }
        break;
    }
  }

  return {
    currentRuntimeVersion: SCENE_TEMPLATE_RUNTIME_VERSION,
    outdated,
    current,
    unidentified,
    notTemplate,
    missingSource,
  };
}

/** 构造面向预检、抽帧与工作台的落后模板温和提醒文案（非阻断错误）。 */
export function formatOutdatedTemplatesNotice(outdated: readonly OutdatedTemplateClip[]): string {
  const sample = outdated
    .slice(0, 3)
    .map((item) => {
      const label = item.clipTitle ? `「${item.clipTitle}」` : item.clipId;
      const versionTag = item.runtimeVersion === null ? '旧版无标记' : `v${item.runtimeVersion}`;
      return `${label}（${item.templateId} · ${versionTag}）`;
    })
    .join('、');
  const suffix = outdated.length > 3 ? ` 等 ${outdated.length} 个片段` : '';
  return `${outdated.length} 个模板可刷新（${sample}${suffix}，可调用 propose_scene({ kind: "refresh_templates" }) 升级至当前运行时 v${SCENE_TEMPLATE_RUNTIME_VERSION}）`;
}
