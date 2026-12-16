import { randomUUID } from 'node:crypto';
import {
  CustomSceneSchema,
  VideoToolSchemas,
  isOverlayTemplateId,
  isSceneTemplateId,
  resolveTemplateProps,
  type AnchorSpec,
  type Clip,
  type ProposedCommand,
  type TemplateId,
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
  readonly addTrack?: ReturnType<typeof planContainer>['addTrack'];
  readonly containerCommands?: ProposedCommand[] | undefined;
  readonly storedProps?: CustomSceneInput['props'] | undefined;
  readonly resolvedTemplateId?: TemplateId | undefined;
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

/** 返修已有片段时若候选 ID 已存在，自动顺延 `-v2` / `-v3` 后缀，避免整段已生成画面白白作废。 */
function uniqueTakeIdForClip(
  ctx: ToolContext,
  clipId: string | undefined,
  requested: string,
): string {
  if (!clipId) return requested;
  const existingClip = ctx.work.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  if (!existingClip || !existingClip.takes.some((t) => t.id === requested)) return requested;
  const base = requested.replace(/-v\d+$/u, '');
  let version = 2;
  let candidate = `${base}-v${version}`;
  while (existingClip.takes.some((t) => t.id === candidate)) {
    version++;
    candidate = `${base}-v${version}`;
  }
  return candidate;
}

function uniqueTemplateTakeId(
  ctx: ToolContext,
  clipId: string | undefined,
  templateId: TemplateId,
  requested?: string,
): string {
  if (requested) return uniqueTakeIdForClip(ctx, clipId, requested);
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

/** 旧画件沿用原有源码与布局生成器，其他画件只接受宿主物化的源码和参数。 */
function materializeTemplate(ctx: ToolContext, input: TemplateSceneInput) {
  const { clipId, templateId, props } = input;
  const targetTitle = clipId
    ? ctx.work.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId)?.title
    : input.clipTitle;
  const clipTitle = targetTitle || clipId || input.summary;
  const { variables } = ctx.work;
  if (isSceneTemplateId(templateId))
    return buildWorkTemplate(templateId, props, variables, clipTitle);
  const { templates } = ctx.services;
  if (!templates?.materializeComponent) throw new Error('尚未接入该画件模板：' + templateId);
  const component = templates.materializeComponent({
    templateId,
    clipTitle,
    ...(props && { props }),
    ...(variables && { variables }),
  });
  // 试跑使用本次投影中的变量值，写入候选则保留变量引用。
  const storedProps = CustomSceneSchema.shape.props.parse(component.props);
  return {
    meta: {
      id: templateId,
      label: clipTitle,
      runtime: component.runtime,
      durationTicks: component.durationTicks,
    },
    code: component.source,
    defaultProps: resolveTemplateProps(templateId, storedProps, variables),
    storedProps,
    opaqueBackdrop: component.opaqueBackdrop,
  };
}

/** 只有未指定目标的透明画件才默认放在顶层叠加轨。缺轨时和片段同卡创建。 */
function overlayTarget(ctx: ToolContext, input: TemplateSceneInput, opaqueBackdrop?: boolean) {
  if (opaqueBackdrop !== false || input.trackId || input.clipId) return;
  const track = ctx.work.tracks.findLast((t) => t.kind === 'overlay');
  if (track) return { trackId: track.id };
  const addTrack = { id: randomUUID(), title: '叠加层', kind: 'overlay' } as const;
  return { trackId: addTrack.id, addTrack };
}

/** 统一准备模板与手写画面，校验通过后才允许进入暂存区。 */
export function prepareSceneRequest(
  ctx: ToolContext,
  input: CustomSceneInput | TemplateSceneInput,
): PreparedSceneRequest {
  if (!('kind' in input)) {
    const parsed = VideoToolSchemas.propose_custom_scene.input.parse(input);
    const takeId = uniqueTakeIdForClip(ctx, parsed.clipId, parsed.takeId);
    return {
      parsed: takeId === parsed.takeId ? parsed : { ...parsed, takeId },
      isTemplate: false,
      explicitPlacement: false,
    };
  }
  const { clipId, takeId, takeLabel, anchor } = input;
  const anchorStartTick = anchor ? resolveAnchorStartTick(ctx, anchor) : undefined;
  const template = materializeTemplate(ctx, input);
  const overlay =
    'opaqueBackdrop' in template ? overlayTarget(ctx, input, template.opaqueBackdrop) : undefined;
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
    ...(overlay && { trackId: overlay.trackId }),
  });
  return {
    parsed,
    isTemplate: true,
    anchor,
    anchorStartTick,
    addTrack: container?.addTrack ?? overlay?.addTrack,
    containerCommands: container?.commands,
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
  const { parsed: p, isTemplate, addTrack } = prepared;
  const isHtml = p.runtime === 'html';
  const track: Track | undefined = addTrack
    ? { ...addTrack, clips: [] }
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
