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
import { loadRawCustomScene } from '../../../infra/media/custom-scene-compiler.js';
import {
  hasPrinciplePrelude,
  looksLikeTemplatePath,
  TEMPLATE_BODY_MATCHERS,
  templateIdFromScenePath,
} from './template-signatures.js';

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

type StagedSources = ReadonlyMap<string, string> | Readonly<Record<string, string>>;

interface MutableAuditBuckets {
  readonly outdated: OutdatedTemplateClip[];
  readonly current: CurrentTemplateClip[];
  readonly unidentified: UnidentifiedTemplateClip[];
  readonly notTemplate: NonTemplateClipRecord[];
  readonly missingSource: MissingTemplateSourceClip[];
}

function inspectHeaderMatch(
  payloadTemplateId: SceneTemplateId | undefined,
  header: { readonly templateId: string; readonly runtimeVersion: number },
): SceneTemplateInspection {
  if (!isSceneTemplateId(header.templateId)) {
    return {
      status: 'unidentified',
      reason: `源码头部声明了未知模板标识「${header.templateId}」`,
    };
  }
  if (payloadTemplateId !== undefined && payloadTemplateId !== header.templateId) {
    return {
      status: 'unidentified',
      reason: `候选元数据模板标识（${payloadTemplateId}）与源码头部标记（${header.templateId}）不一致`,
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

function inspectMatchedBodySignatures(
  matchedBodyIds: readonly SceneTemplateId[],
  idFromPath: SceneTemplateId | undefined,
): SceneTemplateInspection {
  if (matchedBodyIds.length === 1 && matchedBodyIds[0] !== undefined) {
    const matched = matchedBodyIds[0];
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
 * 检查单个 `custom_scene` 候选源码的模板归属与运行时版本状态。
 * - 已带 `@linetest-template <id>@<version>` 头部时直接按版本号与当前常量比对；
 * - 无头部标记时通过 `payload.templateId` 与源码特征做交叉校验，确保旧版模板可识别且不误伤手写画面。
 */
export function inspectSceneTemplateSource(
  payload: Pick<CustomScene, 'path' | 'templateId'>,
  rawSource: string,
): SceneTemplateInspection {
  const header = parseSceneTemplateHeader(rawSource);
  if (header !== null) return inspectHeaderMatch(payload.templateId, header);

  // 无头部版本标记：区分为旧版物化模板、疑似但不可靠模板、或纯手写自定义画面。
  const idFromPayload = payload.templateId;
  const idFromPath = templateIdFromScenePath(payload.path);
  const matchedBodyIds = SCENE_TEMPLATE_IDS.filter((id) => TEMPLATE_BODY_MATCHERS[id](rawSource));
  const pathLooksTemplate = idFromPath !== undefined || looksLikeTemplatePath(payload.path);
  const looksLikeTemplate =
    idFromPayload !== undefined ||
    hasPrinciplePrelude(rawSource) ||
    pathLooksTemplate ||
    matchedBodyIds.length > 0;
  if (!looksLikeTemplate) return { status: 'not_template' };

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
  return inspectMatchedBodySignatures(matchedBodyIds, idFromPath);
}

function selectTargetClips(
  work: WorkDocument,
  clipIds: readonly string[] | undefined,
): readonly Clip[] {
  const allClips = work.tracks.flatMap((track) => track.clips);
  if (clipIds === undefined) return allClips;
  const clipById = new Map(allClips.map((clip) => [clip.id, clip] as const));
  const unique: Clip[] = [];
  const seen = new Set<string>();
  for (const id of clipIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const found = clipById.get(id);
    if (!found) throw new Error('找不到目标片段：' + id);
    unique.push(found);
  }
  return unique;
}

function isStagedSourceMap(value: StagedSources): value is ReadonlyMap<string, string> {
  return value instanceof Map;
}

function readStagedOrDiskSource(
  directory: string,
  scenePath: string,
  stagedSources: StagedSources | undefined,
):
  { readonly ok: true; readonly source: string } | { readonly ok: false; readonly reason: string } {
  const staged =
    stagedSources === undefined
      ? undefined
      : isStagedSourceMap(stagedSources)
        ? stagedSources.get(scenePath)
        : stagedSources[scenePath];
  if (staged !== undefined) return { ok: true, source: staged };
  try {
    return { ok: true, source: loadRawCustomScene(directory, scenePath) };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

function recordInspection(
  buckets: MutableAuditBuckets,
  context: {
    readonly clip: Clip;
    readonly payload: CustomScene;
    readonly includeNonTemplate: boolean;
  },
  result: SceneTemplateInspection,
): void {
  const { clip, payload, includeNonTemplate } = context;
  switch (result.status) {
    case 'current':
      buckets.current.push({
        clipId: clip.id,
        clipTitle: clip.title,
        templateId: result.templateId,
        runtimeVersion: result.runtimeVersion,
      });
      return;
    case 'outdated':
      buckets.outdated.push({
        clipId: clip.id,
        clipTitle: clip.title,
        clip,
        payload,
        templateId: result.templateId,
        runtimeVersion: result.runtimeVersion,
        detectedBy: result.detectedBy,
      });
      return;
    case 'unidentified':
      buckets.unidentified.push({
        clipId: clip.id,
        clipTitle: clip.title,
        path: payload.path,
        reason: result.reason,
      });
      return;
    case 'not_template':
      if (includeNonTemplate) buckets.notTemplate.push({ clipId: clip.id, clipTitle: clip.title });
  }
}

/**
 * 扫描作品中各片段当前采用的模板源码，区分最新、落后可刷新、无法识别与源码缺失。
 * 当提供 `stagedSources`（如待审修改卡投影抽帧）时优先读取暂存源码，避免误读旧磁盘文件。
 */
export function auditWorkSceneTemplates(
  work: WorkDocument,
  directory: string,
  options: {
    readonly stagedSources?: StagedSources;
    readonly clipIds?: readonly string[];
  } = {},
): WorkSceneTemplateAudit {
  const includeNonTemplate = options.clipIds !== undefined;
  const buckets: MutableAuditBuckets = {
    outdated: [],
    current: [],
    unidentified: [],
    notTemplate: [],
    missingSource: [],
  };

  for (const clip of selectTargetClips(work, options.clipIds)) {
    const payload = clip.takes.find((take) => take.id === clip.activeTakeId)?.payload;
    if (!payload || payload.kind !== 'custom_scene') {
      if (includeNonTemplate) buckets.notTemplate.push({ clipId: clip.id, clipTitle: clip.title });
      continue;
    }
    const loaded = readStagedOrDiskSource(directory, payload.path, options.stagedSources);
    if (!loaded.ok) {
      buckets.missingSource.push({
        clipId: clip.id,
        clipTitle: clip.title,
        path: payload.path,
        reason: loaded.reason,
      });
      continue;
    }
    recordInspection(
      buckets,
      { clip, payload, includeNonTemplate },
      inspectSceneTemplateSource(payload, loaded.source),
    );
  }

  return { currentRuntimeVersion: SCENE_TEMPLATE_RUNTIME_VERSION, ...buckets };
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
