import { randomUUID } from 'node:crypto';
import {
  VideoToolSchemas,
  isOverlayTemplateId,
  type AnchorSpec,
  type Clip,
  type ProposedCommand,
  type SceneTemplateId,
  type Track,
  type VideoToolInput,
} from '@linetest/contracts';
import { cueOffset } from '@linetest/core';
import { evaluateCustomScene } from '@linetest/scene-runtime';
import { placeOverlays } from '../../../domains/media/index.js';
import { buildWorkTemplate } from '../../../domains/templates/index.js';
import type { ToolContext } from '../tool-context.js';
import { planContainer } from './container-proposal.js';

export type CustomSceneInput = VideoToolInput<'propose_custom_scene'>;
export type TemplateSceneInput = Extract<VideoToolInput<'propose_scene'>, { kind: 'template' }>;

export interface PreparedSceneRequest {
  readonly parsed: CustomSceneInput;
  readonly isTemplate: boolean;
  readonly anchor?: AnchorSpec | undefined;
  readonly anchorStartTick?: number | undefined;
  readonly container?: ReturnType<typeof planContainer> | undefined;
  readonly storedProps?: CustomSceneInput['props'] | undefined;
  readonly resolvedTemplateId?: SceneTemplateId | undefined;
  readonly explicitPlacement: boolean;
}

function resolveAnchorStartTick(ctx: ToolContext, anchor: AnchorSpec): number {
  const { targetClipId, cueId, offsetTicks } = anchor;
  const target = ctx.work.tracks.flatMap((t) => t.clips).find((c) => c.id === targetClipId);
  if (!target) throw new Error('词锚目标片段不存在：' + targetClipId);
  const offset = cueOffset(target, cueId);
  if (offset === undefined) throw new Error('词锚节点或当前采用的旁白词不存在：' + cueId);
  const timeline = ctx.editor.domain.resolve(ctx.work);
  const timing = timeline.clips.find((c) => c.clipId === targetClipId);
  if (!timing || timeline.unresolved.some((c) => c.clipId === targetClipId)) {
    throw new Error('词锚目标片段的起点无法解析');
  }
  const resolved = timing.range.startTick + offset + offsetTicks;
  if (!Number.isSafeInteger(resolved) || resolved < 0) {
    throw new Error('词锚解析起点超出有效时间范围');
  }
  // 显式起点保留为作品的基础区间，当前占位按真实词锚求值。
  return resolved;
}

function uniqueTemplateTakeId(
  ctx: ToolContext,
  clipId: string | undefined,
  templateId: SceneTemplateId,
  requested?: string,
): string {
  if (requested) return requested;
  if (!clipId) return 'original';
  const existingClip = ctx.work.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  let takeId = `template-${templateId}-${randomUUID().slice(0, 8)}`;
  while (existingClip?.takes.some((t) => t.id === takeId)) {
    takeId = `template-${templateId}-${randomUUID().slice(0, 8)}`;
  }
  return takeId;
}

function resolveTemplatePlacementFields(
  input: TemplateSceneInput,
  anchorStartTick: number | undefined,
  container: ReturnType<typeof planContainer> | undefined,
  metaDurationTicks: number,
) {
  if (input.clipId) return {};
  return {
    trackId: container?.trackId ?? input.trackId,
    startTick: input.startTick ?? anchorStartTick ?? container?.startTick,
    durationTicks: input.durationTicks ?? container?.durationTicks ?? metaDurationTicks,
  };
}

export function prepareSceneRequest(
  ctx: ToolContext,
  input: CustomSceneInput | TemplateSceneInput,
): PreparedSceneRequest {
  if (!('kind' in input)) {
    return {
      parsed: VideoToolSchemas.propose_custom_scene.input.parse(input),
      isTemplate: false,
      explicitPlacement: false,
    };
  }
  const { clipId, templateId, props: customProps, takeId, takeLabel, anchor } = input;
  const anchorStartTick = anchor ? resolveAnchorStartTick(ctx, anchor) : undefined;
  const targetTitle = clipId
    ? ctx.work.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId)?.title
    : input.clipTitle;
  const template = buildWorkTemplate(
    templateId,
    customProps,
    ctx.work.variables,
    targetTitle || clipId || input.summary,
  );
  const { meta, code, defaultProps, storedProps } = template;
  const container =
    'layout' in template ? planContainer(ctx, input, template.layout, anchorStartTick) : undefined;
  const parsed = VideoToolSchemas.propose_custom_scene.input.parse({
    summary: input.summary,
    clipId,
    clipTitle: input.clipTitle,
    supersedesCardId: input.supersedesCardId,
    takeId: uniqueTemplateTakeId(ctx, clipId, meta.id, takeId),
    label: takeLabel ?? meta.label,
    runtime: meta.runtime,
    code,
    fileName: `${meta.id}-${randomUUID()}.ts`,
    props: defaultProps,
    ...resolveTemplatePlacementFields(input, anchorStartTick, container, meta.durationTicks),
  });
  return {
    parsed,
    isTemplate: true,
    anchor,
    anchorStartTick,
    container,
    storedProps,
    resolvedTemplateId: meta.id,
    explicitPlacement: input.props?.placement !== undefined,
  };
}

function assertReplaceableTargetClip(
  ctx: ToolContext,
  p: CustomSceneInput,
  sceneKind: '界面复刻' | '模板',
): Clip {
  const targetTrack = ctx.work.tracks.find((t) => t.clips.some((c) => c.id === p.clipId));
  const targetClip = targetTrack?.clips.find((c) => c.id === p.clipId);
  if (!targetTrack || !targetClip) throw new Error('找不到目标片段：' + p.clipId);
  if (targetTrack.kind !== 'main' && targetTrack.kind !== 'overlay') {
    throw new Error(sceneKind + '只能原位替换主画面轨或叠加轨上的片段');
  }
  const clipLabel = targetClip.title
    ? `「${targetClip.title}」（${targetClip.id}）`
    : targetClip.id;
  if (targetClip.locks.locked) {
    throw new Error(
      `目标片段${clipLabel}已被定稿锁锁定，无法原位替换为${sceneKind}，请先解锁后再操作`,
    );
  }
  if (targetClip.locks.elementIds.length > 0) {
    throw new Error(
      `目标片段${clipLabel}包含定稿锁定元素（${targetClip.locks.elementIds.join('、')}），无法原位替换为${sceneKind}，请先解锁后再操作`,
    );
  }
  if (targetClip.takes.some((t) => t.id === p.takeId)) {
    throw new Error('目标片段已存在同名候选 ID：' + p.takeId);
  }
  return targetClip;
}

export function resolveTargetTrackAndClip(
  ctx: ToolContext,
  prepared: PreparedSceneRequest,
): { track: Track | undefined; targetClip: Clip | undefined } {
  const { parsed: p, isTemplate, container } = prepared;
  const isHtml = p.runtime === 'html';
  const track: Track | undefined = container?.addTrack
    ? { ...container.addTrack, clips: [] }
    : ctx.work.tracks.find(
        (t) => !p.clipId && (p.trackId ? t.id === p.trackId : t.kind === 'main'),
      );
  if (p.clipId) {
    const targetClip =
      isTemplate || isHtml
        ? assertReplaceableTargetClip(ctx, p, isHtml ? '界面复刻' : '模板')
        : undefined;
    return { track, targetClip };
  }
  if (!track) throw new Error('目标轨道不存在');
  return { track, targetClip: undefined };
}

export async function smokeCheckCustomScene(
  ctx: ToolContext,
  options: {
    parsed: CustomSceneInput;
    isTemplate: boolean;
    stagingPath: string;
    transpiled: string;
  },
) {
  const { work, inspector, editor, request } = ctx;
  const { parsed: p, isTemplate, stagingPath, transpiled } = options;
  const width = work.aspectRatio === '9:16' ? 1080 : 1920;
  const height = work.aspectRatio === '9:16' ? 1920 : 1080;
  if (p.runtime === 'svg') {
    evaluateCustomScene(transpiled, {
      frameIndex: 0,
      localFrame: 0,
      totalFrames: 90,
      progress: 0.5,
      width,
      height,
      fps: work.fps,
      theme: work.visualTheme,
      props: p.props,
    });
    return;
  }
  if (inspector.smokeRenderSurface && (p.runtime === 'canvas2d' || p.runtime === 'three')) {
    const timeSec = work.fps.numerator > 0 ? (45 * work.fps.denominator) / work.fps.numerator : 0;
    await inspector.smokeRenderSurface({
      surface: {
        clipId: p.clipId ?? 'smoke-preview',
        path: stagingPath,
        runtime: p.runtime,
        frameIndex: 45,
        localFrame: 45,
        totalFrames: 90,
        progress: 0.5,
        timeSec,
        width,
        height,
        fps: work.fps,
        theme: work.visualTheme,
        props: p.props,
      },
      compiledSource: transpiled,
      work,
      workDirectory: editor.repo.directory,
      signal: request,
    });
    return;
  }
  if (isTemplate) throw new Error('画面模板需要离屏渲染校验');
}

export async function maybePlaceOverlayTemplate(
  ctx: ToolContext,
  prepared: PreparedSceneRequest,
  options: {
    stagingPath: string;
    transpiled: string;
    commands: ProposedCommand[];
  },
) {
  const { parsed: p, isTemplate, resolvedTemplateId, storedProps, explicitPlacement } = prepared;
  if (
    !isTemplate ||
    !resolvedTemplateId ||
    !isOverlayTemplateId(resolvedTemplateId) ||
    typeof p.props.placement !== 'string'
  ) {
    return [];
  }
  const placements = await placeOverlays(
    ctx.editor,
    options.commands,
    new Map([[options.stagingPath, { compiled: options.transpiled, explicit: explicitPlacement }]]),
    { analysis: ctx.services.analysis, signal: ctx.request, base: ctx.work },
  );
  if (placements[0]) {
    p.props.placement = placements[0].placement;
    if (storedProps) storedProps.placement = placements[0].placement;
  }
  return placements;
}
