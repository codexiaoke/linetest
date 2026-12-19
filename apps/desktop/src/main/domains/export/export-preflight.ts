import { win32 } from 'node:path';
import { statSync } from 'node:fs';
import {
  assetLicenseWarnings,
  ExportPreflightSchema,
  originalAudioId,
  type AspectRatio,
  type AssetRecord,
  type CustomSceneRuntime,
  type ExportPreflight,
  type ExportPreflightIssue,
  type WorkCut,
  type WorkDocument,
} from '@linetest/contracts';
import { resolveTimeline } from '@linetest/core';
import {
  evalFrame,
  type CustomSceneSources,
  type PreparedWorkScenes,
} from '@linetest/scene-runtime';
import {
  compositionSnapshot,
  fileDigest,
  isCompositionIssue,
  prepareLayoutAudit,
  type CompositionSource,
} from '../media/index.js';
import { audioIntervals, audioSamples, audioTimelineSamples } from './export-bridge.js';
import { auditMainTrackGaps } from './export-gap-audit.js';
import { cutFrameSources, planCutExport, type CutExport } from './cut-export.js';
import type { OverlayExport } from './overlay-export.js';
import { workPath } from '../../infra/acp-policy.js';
import { loadCompiledCustomScene } from '../../infra/media/custom-scene-compiler.js';
import { auditWorkSceneTemplates, formatOutdatedTemplatesNotice } from '../templates/index.js';

/** 导出前预检选项。 */
export interface RunExportPreflightOptions {
  readonly aspectRatios?: readonly AspectRatio[] | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly analysis?: CompositionSource | undefined;
  readonly overlay?: OverlayExport | undefined;
  readonly cut?: WorkCut | undefined;
}

type LayoutAudit = Awaited<ReturnType<typeof prepareLayoutAudit>>['audit'];

/** 收集每个片段需要抽检的代表帧号（首帧与中点帧），控制预检耗时在毫秒级。 */
function representativeFrames(
  timeline: ReturnType<typeof resolveTimeline>,
  clipIds?: ReadonlySet<string>,
  cut?: CutExport,
  maxSamples = 24,
): number[] {
  const set = new Set<number>(cut ? [] : [0]);
  for (const clip of timeline.clips) {
    if (clipIds && !clipIds.has(clip.clipId)) continue;
    for (const window of cut?.frames ?? [clip]) {
      const start = Math.max(clip.startFrame, window.startFrame);
      const end = Math.min(clip.endFrame, window.endFrame);
      if (end <= start) continue;
      set.add(start);
      if (end > start + 1) set.add(Math.floor((start + end) / 2));
      if (set.size >= maxSamples) return [...set].sort((a, b) => a - b);
    }
  }
  return [...set].sort((a, b) => a - b);
}

function collectCutAudioAssetIds(
  work: WorkDocument,
  prepared: PreparedWorkScenes,
  cut: CutExport,
  activeAssetIds: Set<string>,
): void {
  // 声音按实际混音区间另算，覆盖帧间的极短声音和转场前后延展的原声。
  for (const { asset, timing } of audioIntervals(
    prepared,
    work.assets,
    work.tracks,
    work.audioMix,
  )) {
    const { start, end } = audioTimelineSamples(timing);
    const hits = cut.audio.some(
      (w) =>
        Math.max(start, audioSamples(w.startSeconds)) < Math.min(end, audioSamples(w.endSeconds)),
    );
    if (hits) activeAssetIds.add(asset.id);
  }
}

function collectClipReferences(
  sources: WorkDocument,
  cut: CutExport | undefined,
  overlay: OverlayExport | undefined,
  activeAssetIds: Set<string>,
): Map<string, CustomSceneRuntime> {
  const customSceneRuntimes = new Map<string, CustomSceneRuntime>();
  for (const clip of sources.tracks.flatMap((t) => t.clips)) {
    const payload = clip.takes.find((t) => t.id === clip.activeTakeId)?.payload;
    if (!payload) continue;
    if (payload.kind === 'media' && (!cut || payload.stream === 'visual'))
      activeAssetIds.add(payload.assetId);
    const voice = !cut && !overlay && originalAudioId(payload);
    if (voice) activeAssetIds.add(voice);
    if (!cut && payload.kind === 'narration' && payload.assetId)
      activeAssetIds.add(payload.assetId);
    if (payload.kind === 'custom_scene')
      customSceneRuntimes.set(payload.path, payload.runtime ?? 'svg');
  }
  return customSceneRuntimes;
}

function missingAssetIssue(targetId: string, message: string): ExportPreflightIssue {
  return { severity: 'error', category: 'missing_asset', targetId, message };
}

async function verifySingleAsset(
  asset: AssetRecord,
  directory: string,
  signal: AbortSignal | undefined,
): Promise<{ checked: boolean; issue?: ExportPreflightIssue }> {
  const displayPath = win32.basename(asset.location.path);
  let file: string;
  try {
    file =
      asset.location.kind === 'archived'
        ? workPath(directory, asset.location.path)
        : asset.location.path;
  } catch {
    signal?.throwIfAborted();
    return {
      checked: false,
      issue: missingAssetIssue(asset.id, '素材路径非法或越界：' + displayPath),
    };
  }
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) {
    return { checked: false, issue: missingAssetIssue(asset.id, '素材文件缺失：' + displayPath) };
  }
  try {
    if ((await fileDigest(file, signal)) !== asset.sha256) {
      return {
        checked: true,
        issue: missingAssetIssue(asset.id, '素材内容已变动：' + displayPath),
      };
    }
  } catch {
    signal?.throwIfAborted();
    return {
      checked: true,
      issue: missingAssetIssue(asset.id, '无法读取素材文件：' + displayPath),
    };
  }
  return { checked: true };
}

async function verifyActiveAssets(
  work: WorkDocument,
  directory: string,
  activeAssetIds: ReadonlySet<string>,
  signal: AbortSignal | undefined,
): Promise<ExportPreflightIssue[]> {
  // 1. 宿主派生音频也必须核验原件，只在汇总来源时跳过。
  const issues: ExportPreflightIssue[] = [];
  const checkedAssets: AssetRecord[] = [];
  for (const asset of work.assets) {
    if (!activeAssetIds.has(asset.id)) continue;
    signal?.throwIfAborted();
    const result = await verifySingleAsset(asset, directory, signal);
    if (result.issue) issues.push(result.issue);
    if (result.checked) checkedAssets.push(asset);
  }
  for (const warning of assetLicenseWarnings(checkedAssets)) {
    issues.push({ severity: 'warning', category: 'unconfirmed_license', ...warning });
  }
  return issues;
}

function compileCustomScenes(
  directory: string,
  runtimes: ReadonlyMap<string, CustomSceneRuntime>,
  signal: AbortSignal | undefined,
  issues: ExportPreflightIssue[],
): Record<string, string> {
  const customScenes: Record<string, string> = Object.create(null);
  for (const [scenePath, runtime] of runtimes) {
    signal?.throwIfAborted();
    try {
      customScenes[scenePath] = loadCompiledCustomScene(directory, scenePath, runtime);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      issues.push({
        severity: 'error',
        category: 'custom_scene',
        targetId: scenePath,
        message: `自定义画面校验失败（${scenePath}）：${reason}`,
      });
    }
  }
  return customScenes;
}

interface LayoutAuditParams {
  readonly work: WorkDocument;
  readonly timeline: ReturnType<typeof resolveTimeline>;
  readonly prepared: PreparedWorkScenes;
  readonly audit: LayoutAudit;
  readonly customScenes: Record<string, string>;
  readonly aspectRatios: readonly AspectRatio[];
  readonly overlay: OverlayExport | undefined;
  readonly cut: CutExport | undefined;
  readonly signal: AbortSignal | undefined;
}

function appendFrameLayoutIssues(
  frameIssues: ReturnType<LayoutAudit['inspect']>,
  meta: {
    aspectRatio: AspectRatio;
    frameIndex: number;
    multiRatio: boolean;
    reported: Set<string>;
    issues: ExportPreflightIssue[];
  },
): void {
  const { aspectRatio, frameIndex, multiRatio, reported, issues } = meta;
  for (const issue of frameIssues) {
    const composition = isCompositionIssue(issue.kind);
    const target = composition ? issue.elementIds[0] : issue.elementIds.join(',');
    const dedupeKey = `${aspectRatio}:${issue.kind}:${target}`;
    if (reported.has(dedupeKey)) continue;
    reported.add(dedupeKey);
    issues.push({
      severity: 'warning',
      category: 'layout',
      ...(composition
        ? {
            message: multiRatio ? `[${aspectRatio}] ${issue.message}` : issue.message,
            targetId: issue.elementIds[0],
          }
        : { message: `[${aspectRatio} · F${frameIndex}] ${issue.message}` }),
    });
  }
}

function auditLayoutForRatio(
  aspectRatio: AspectRatio,
  state: {
    params: LayoutAuditParams;
    ratios: readonly AspectRatio[];
    regular: ReadonlySet<number>;
    sampleFrames: readonly number[];
    reported: Set<string>;
    issues: ExportPreflightIssue[];
  },
): void {
  const { params, ratios, regular, sampleFrames, reported, issues } = state;
  const baseViewport =
    aspectRatio === '9:16'
      ? { aspectRatio, widthPx: 1080, heightPx: 1920 }
      : { aspectRatio, widthPx: 1920, heightPx: 1080 };
  const viewport = params.overlay
    ? { ...baseViewport, overlayClipIds: params.overlay.clipIds }
    : baseViewport;
  for (const frameIndex of sampleFrames) {
    params.signal?.throwIfAborted();
    try {
      const frame = evalFrame(
        params.prepared,
        frameIndex,
        viewport,
        {},
        params.customScenes as CustomSceneSources,
      );
      const found = params.audit.inspect(frame, { compositionOnly: !regular.has(frameIndex) });
      appendFrameLayoutIssues(found, {
        aspectRatio,
        frameIndex,
        multiRatio: ratios.length > 1,
        reported,
        issues,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      issues.push({
        severity: 'error',
        category: 'custom_scene',
        message: `[${aspectRatio} · F${frameIndex}] 画面求值失败：${reason}`,
      });
      break;
    }
  }
}

function auditLayoutAcrossRatios(params: LayoutAuditParams, issues: ExportPreflightIssue[]): void {
  if (!params.overlay && !params.cut) {
    issues.push(...auditMainTrackGaps(params.work, params.timeline));
  }
  const ratios =
    params.aspectRatios.length > 0 ? [...new Set(params.aspectRatios)] : [params.work.aspectRatio];
  const regular = new Set(
    representativeFrames(params.timeline, params.overlay?.clipIds, params.cut),
  );
  const sampleFrames = params.audit
    .sampleFrames(regular)
    .filter(
      (index) =>
        !params.cut || params.cut.frames.some((w) => w.startFrame <= index && index < w.endFrame),
    );
  const reported = new Set<string>();
  for (const aspectRatio of ratios) {
    auditLayoutForRatio(aspectRatio, { params, ratios, regular, sampleFrames, reported, issues });
  }
}

/**
 * 导出前统一预检（FR-12）：
 * 核对活跃素材文件是否存在及指纹匹配、授权确认状态、自定义画面能否通过沙箱编译，
 * 以及指定画幅下关键帧的排版溢出/重叠告警。
 */
export async function runExportPreflight(
  work: WorkDocument,
  directory: string,
  options: RunExportPreflightOptions = {},
): Promise<ExportPreflight> {
  const { aspectRatios = [work.aspectRatio], signal, analysis, overlay, cut: selected } = options;
  const timeline = overlay?.timeline ?? resolveTimeline(work);
  const cut = selected && planCutExport(selected, work.fps);
  const layers = overlay?.sources ?? work;
  const sources = cut ? cutFrameSources(layers, timeline, cut) : layers;
  const { prepared, audit } = await prepareLayoutAudit(work, timeline, {
    directory,
    sources: compositionSnapshot(cut ? sources : work, analysis),
    signal,
  });
  // 精华版与离屏读取共用选段的视觉素材集合，包括转场期间前镜 HTML/SVG 可动态引用的图片与视频。
  const activeAssetIds = new Set(
    cut
      ? sources.assets.filter((a) => a.kind === 'image' || a.kind === 'video').map((a) => a.id)
      : [],
  );
  if (cut && !overlay) collectCutAudioAssetIds(work, prepared, cut, activeAssetIds);
  const customSceneRuntimes = collectClipReferences(sources, cut, overlay, activeAssetIds);
  const issues = await verifyActiveAssets(work, directory, activeAssetIds, signal);
  const customScenes = compileCustomScenes(directory, customSceneRuntimes, signal, issues);

  signal?.throwIfAborted();
  const templateAudit = auditWorkSceneTemplates(sources, directory);
  if (templateAudit.outdated.length > 0) {
    issues.push({
      severity: 'warning',
      category: 'outdated_template',
      message: formatOutdatedTemplatesNotice(templateAudit.outdated),
    });
  }
  auditLayoutAcrossRatios(
    { work, timeline, prepared, audit, customScenes, aspectRatios, overlay, cut, signal },
    issues,
  );

  return ExportPreflightSchema.parse({ ok: !issues.some((i) => i.severity === 'error'), issues });
}
