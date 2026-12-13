import { win32 } from 'node:path';
import { statSync } from 'node:fs';
import {
  ExportPreflightSchema,
  originalAudioId,
  type AspectRatio,
  type CustomSceneRuntime,
  type ExportPreflight,
  type ExportPreflightIssue,
  type WorkCut,
  type WorkDocument,
} from '@linetest/contracts';
import { resolveTimeline } from '@linetest/core';
import { evalFrame, type CustomSceneSources } from '@linetest/scene-runtime';
import {
  compositionSnapshot,
  prepareLayoutAudit,
  isCompositionIssue,
  type CompositionSource,
} from './composition-audit.js';
import {
  audioIntervals,
  audioSamples,
  audioTimelineSamples,
} from '../renderer/features/preview/audio-schedule.js';
import { cutFrameSources, planCutExport, type CutExport } from './cut-export.js';
import type { OverlayExport } from './overlay-export.js';
import { workPath } from './acp-policy.js';
import { fileDigest } from './asset-ingest.js';
import { loadCompiledCustomScene } from './custom-scene-compiler.js';
import { auditWorkSceneTemplates, formatOutdatedTemplatesNotice } from './template-versioning.js';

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
      if (set.size >= maxSamples) break;
    }
    if (set.size >= maxSamples) break;
  }
  return [...set].sort((a, b) => a - b);
}

/**
 * 导出前统一预检（FR-12）：
 * 核对活跃素材文件是否存在及指纹匹配、授权确认状态、自定义画面能否通过沙箱编译，
 * 以及指定画幅下关键帧的排版溢出/重叠告警。
 */
export async function runExportPreflight(
  work: WorkDocument,
  directory: string,
  aspectRatios: readonly AspectRatio[] = [work.aspectRatio],
  signal?: AbortSignal,
  analysis?: CompositionSource,
  overlay?: OverlayExport,
  selected?: WorkCut,
): Promise<ExportPreflight> {
  const issues: ExportPreflightIssue[] = [];
  const activeAssetIds = new Set<string>();
  const customSceneRuntimes = new Map<string, CustomSceneRuntime>();

  const timeline = overlay?.timeline ?? resolveTimeline(work);
  const cut = selected && planCutExport(selected, work.fps);
  const layers = overlay?.sources ?? work;
  const sources = cut ? cutFrameSources(layers, timeline, cut) : layers;
  const { prepared, audit } = await prepareLayoutAudit(
    work,
    timeline,
    directory,
    compositionSnapshot(cut ? sources : work, analysis),
    signal,
  );
  // 声音按实际混音区间另算，覆盖帧间的极短声音和转场前后延展的原声。
  if (cut && !overlay) {
    for (const { asset, timing } of audioIntervals(
      prepared,
      work.assets,
      work.tracks,
      work.audioMix,
    )) {
      const { start, end } = audioTimelineSamples(timing);
      if (
        cut.audio.some(
          (w) =>
            Math.max(start, audioSamples(w.startSeconds)) <
            Math.min(end, audioSamples(w.endSeconds)),
        )
      )
        activeAssetIds.add(asset.id);
    }
  }
  for (const track of sources.tracks) {
    for (const clip of track.clips) {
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
  }

  // 1. 素材存在性、内容指纹与授权状态
  for (const asset of work.assets) {
    if (!activeAssetIds.has(asset.id)) continue;
    signal?.throwIfAborted();
    const displayPath =
      asset.location.kind === 'external'
        ? win32.basename(asset.location.path)
        : asset.location.path;
    let file: string;
    try {
      file =
        asset.location.kind === 'archived'
          ? workPath(directory, asset.location.path)
          : asset.location.path;
    } catch {
      signal?.throwIfAborted();
      issues.push({
        severity: 'error',
        category: 'missing_asset',
        targetId: asset.id,
        message: '素材路径非法或越界：' + displayPath,
      });
      continue;
    }
    const stat = statSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile()) {
      issues.push({
        severity: 'error',
        category: 'missing_asset',
        targetId: asset.id,
        message: '素材文件缺失：' + displayPath,
      });
      continue;
    }
    try {
      const digest = await fileDigest(file, signal);
      if (digest !== asset.sha256) {
        issues.push({
          severity: 'error',
          category: 'missing_asset',
          targetId: asset.id,
          message: '素材内容已变动（指纹不符）：' + displayPath,
        });
      }
    } catch {
      signal?.throwIfAborted();
      issues.push({
        severity: 'error',
        category: 'missing_asset',
        targetId: asset.id,
        message: '无法读取素材文件：' + displayPath,
      });
    }
    if (asset.licenseStatus === 'unconfirmed' || asset.licenseStatus === 'restricted') {
      issues.push({
        severity: 'warning',
        category: 'unconfirmed_license',
        targetId: asset.id,
        message:
          (asset.licenseStatus === 'restricted' ? '素材授权受限：' : '素材尚未确认授权：') +
          displayPath,
      });
    }
  }

  // 2. 自定义画面编译与静态安全门禁检查
  const customScenes: Record<string, string> = Object.create(null);
  for (const [scenePath, runtime] of customSceneRuntimes) {
    signal?.throwIfAborted();
    try {
      customScenes[scenePath] = loadCompiledCustomScene(directory, scenePath, runtime);
    } catch (error) {
      issues.push({
        severity: 'error',
        category: 'custom_scene',
        targetId: scenePath,
        message:
          '自定义画面校验失败（' +
          scenePath +
          '）：' +
          (error instanceof Error ? error.message : String(error)),
      });
    }
  }

  // 2.5 场景模板运行时版本体检（温和提醒，绝不阻断导出）
  signal?.throwIfAborted();
  const templateAudit = auditWorkSceneTemplates(sources, directory);
  if (templateAudit.outdated.length > 0) {
    issues.push({
      severity: 'warning',
      category: 'outdated_template',
      message: formatOutdatedTemplatesNotice(templateAudit.outdated),
    });
  }

  // 3. 按目标画幅抽检关键帧排版（截断 / 重叠 / 安全区溢出）
  const ratios = aspectRatios.length > 0 ? [...new Set(aspectRatios)] : [work.aspectRatio];
  const regular = new Set(representativeFrames(timeline, overlay?.clipIds, cut));
  const sampleFrames = audit
    .sampleFrames(regular)
    .filter((index) => !cut || cut.frames.some((w) => w.startFrame <= index && index < w.endFrame));
  const reportedLayout = new Set<string>();
  for (const aspectRatio of ratios) {
    const viewport =
      aspectRatio === '9:16'
        ? { aspectRatio, widthPx: 1080, heightPx: 1920 }
        : { aspectRatio, widthPx: 1920, heightPx: 1080 };
    for (const frameIndex of sampleFrames) {
      signal?.throwIfAborted();
      try {
        const frame = evalFrame(
          prepared,
          frameIndex,
          overlay ? { ...viewport, overlayClipIds: overlay.clipIds } : viewport,
          {},
          customScenes as CustomSceneSources,
        );
        for (const issue of audit.inspect(frame, { compositionOnly: !regular.has(frameIndex) })) {
          const composition = isCompositionIssue(issue.kind);
          const target = composition ? issue.elementIds[0] : issue.elementIds.join(',');
          const dedupeKey = aspectRatio + ':' + issue.kind + ':' + target;
          if (reportedLayout.has(dedupeKey)) continue;
          reportedLayout.add(dedupeKey);
          issues.push({
            severity: 'warning',
            category: 'layout',
            ...(composition
              ? {
                  message: ratios.length > 1 ? `[${aspectRatio}] ${issue.message}` : issue.message,
                  targetId: issue.elementIds[0],
                }
              : { message: `[${aspectRatio} · F${frameIndex}] ${issue.message}` }),
          });
        }
      } catch (error) {
        issues.push({
          severity: 'error',
          category: 'custom_scene',
          message:
            `[${aspectRatio} · F${frameIndex}] 画面求值失败：` +
            (error instanceof Error ? error.message : String(error)),
        });
        break;
      }
    }
  }

  return ExportPreflightSchema.parse({
    ok: !issues.some((i) => i.severity === 'error'),
    issues,
  });
}
