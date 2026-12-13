import type { PortraitReflowWarning } from '@linetest/contracts';
import { resolveTimeline, type ProjectedWork } from '@linetest/core';
import { evalFrame, type CustomSceneSources, type LayoutIssue } from '@linetest/scene-runtime';
import {
  compositionSnapshot,
  prepareLayoutAudit,
  isCompositionIssue,
  type CompositionSource,
} from './composition-audit.js';
import { loadCompiledCustomScene } from './custom-scene-compiler.js';

const PORTRAIT_VIEWPORT = {
  aspectRatio: '9:16' as const,
  widthPx: 1080,
  heightPx: 1920,
};

function mapIssueReason(
  kind: Exclude<LayoutIssue['kind'], PortraitReflowWarning['compositionKind']>,
): PortraitReflowWarning['reason'] {
  switch (kind) {
    case 'overlap':
      return 'overlap';
    case 'font_too_small':
      return 'small_text';
    case 'outside_safe_area':
    case 'text_truncated':
      return 'overflow';
  }
}

function collectSampleFrames(
  timeline: ReturnType<typeof resolveTimeline>,
  selectedClipIds?: ReadonlySet<string>,
  maxSamples = 24,
): number[] {
  const frames = new Set<number>();
  const clips = selectedClipIds
    ? timeline.clips.filter((clip) => selectedClipIds.has(clip.clipId))
    : timeline.clips;
  for (const clip of clips) {
    if (clip.endFrame <= clip.startFrame) continue;
    frames.add(clip.startFrame);
    if (clip.endFrame > clip.startFrame + 1) {
      frames.add(Math.floor((clip.startFrame + clip.endFrame) / 2));
    }
    if (frames.size >= maxSamples) break;
  }
  return [...frames].sort((a, b) => a - b);
}

/**
 * 在主进程装配层用 `@linetest/scene-runtime` 对竖屏 9:16 做代表帧排版抽检（保持 `@linetest/core` 零渲染运行时依赖）：
 * - 按选中片段（或缺省全片）采样首帧与中点帧（常规最多 24 帧，另逐段加测包装遮挡），调用 `evalFrame` + `inspectFrameLayout`；
 * - 将帧级重叠、越界、截断与字号告警归一化为 `PortraitReflowWarning` 并按片段+元素+类型去重；
 * - 单个自定义画面编译或单帧求值异常时跳过该项，避免阻断正常竖屏重排流程。
 */
export async function samplePortraitLayoutWarnings(
  work: ProjectedWork,
  directory: string | undefined,
  clipIds?: readonly string[],
  analysis?: CompositionSource,
  signal?: AbortSignal,
): Promise<PortraitReflowWarning[]> {
  const selected = clipIds?.length ? new Set(clipIds) : undefined;
  const timeline = resolveTimeline(work);
  const regular = new Set(collectSampleFrames(timeline, selected));
  if (!regular.size) return [];

  const customScenes: Record<string, string> = Object.create(null);
  if (directory) {
    for (const track of work.tracks) {
      for (const clip of track.clips) {
        const payload = clip.takes.find((t) => t.id === clip.activeTakeId)?.payload;
        if (payload?.kind !== 'custom_scene' || payload.path in customScenes) continue;
        try {
          customScenes[payload.path] = loadCompiledCustomScene(
            directory,
            payload.path,
            payload.runtime ?? 'svg',
          );
        } catch {
          // 受损或缺失的自定义画面由预检与抽帧显式报错，此处不阻断竖屏重排采样。
        }
      }
    }
  }

  const { prepared, audit } = await prepareLayoutAudit(
    work,
    timeline,
    directory,
    compositionSnapshot(work, analysis),
    signal,
  );
  const sampleFrames = audit.sampleFrames(regular);
  const warnings: PortraitReflowWarning[] = [];
  const seen = new Set<string>();

  for (const frameIndex of sampleFrames) {
    signal?.throwIfAborted();
    let frame: ReturnType<typeof evalFrame>;
    try {
      frame = evalFrame(
        prepared,
        frameIndex,
        PORTRAIT_VIEWPORT,
        {},
        customScenes as CustomSceneSources,
      );
    } catch {
      continue;
    }

    const elementOwner = new Map<string, { clipId: string; isSubtitle: boolean }>();
    for (const layer of frame.layers) {
      const isSubtitle = layer.trackKind === 'voice' || layer.trackKind === 'cue';
      elementOwner.set(layer.clipId, { clipId: layer.clipId, isSubtitle });
      for (const el of layer.elements) {
        elementOwner.set(el.id, { clipId: layer.clipId, isSubtitle });
      }
    }

    for (const issue of audit.inspect(frame, { compositionOnly: !regular.has(frameIndex) })) {
      if (isCompositionIssue(issue.kind)) {
        // 模板测量 ID 可在多段间重复。构图按实际包装片段、类别去重，保留首次命中帧。
        const clipId = issue.elementIds[0];
        if (!clipId || (selected && !issue.elementIds.some((id) => selected.has(id)))) continue;
        const key = clipId + ':' + issue.kind;
        if (!seen.has(key))
          warnings.push({
            clipId,
            reason: 'overlap',
            compositionKind: issue.kind,
            message: issue.message,
          });
        seen.add(key);
        continue;
      }
      const owners = issue.elementIds
        .map((id) => ({ elementId: id, owner: elementOwner.get(id) }))
        .filter(
          (entry): entry is { elementId: string; owner: { clipId: string; isSubtitle: boolean } } =>
            Boolean(entry.owner),
        );
      if (owners.length === 0) continue;
      const scopedOwners = selected
        ? owners.filter((entry) => selected.has(entry.owner.clipId))
        : owners;
      if (scopedOwners.length === 0) continue;
      // 优先归属到非字幕前景片段，便于用户在时间轴直接点击跳转修正构图。
      const primary = scopedOwners.find((entry) => !entry.owner.isSubtitle) ?? scopedOwners[0];
      if (!primary) continue;

      const reason = mapIssueReason(issue.kind);
      const dedupeKey = `${primary.owner.clipId}:${reason}:${issue.elementIds.join(',')}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      warnings.push({
        clipId: primary.owner.clipId,
        elementId: primary.elementId,
        reason,
        message: `[F${frameIndex}] ${issue.elementIds.join('、')}：${issue.message}`,
      });
    }
  }

  return warnings;
}

/** 合并 `planPortraitReflow` 静态布局提醒与帧级排版检查提醒，保留原顺序并去除重复条目。 */
export function mergePortraitWarnings(
  baseWarnings: readonly PortraitReflowWarning[],
  frameWarnings: readonly PortraitReflowWarning[],
): PortraitReflowWarning[] {
  const merged: PortraitReflowWarning[] = [...baseWarnings];
  const existing = new Set(
    baseWarnings.map((w) => `${w.clipId}:${w.compositionKind ?? w.reason}:${w.elementId ?? ''}`),
  );
  for (const warning of frameWarnings) {
    const key = `${warning.clipId}:${warning.compositionKind ?? warning.reason}:${warning.elementId ?? ''}`;
    if (existing.has(key)) continue;
    existing.add(key);
    merged.push(warning);
  }
  return merged;
}
