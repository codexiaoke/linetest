import { randomUUID } from 'node:crypto';
import {
  CustomSceneSchema,
  isOverlayTemplateId,
  isSceneTemplateId,
  overlayPlacements,
  resolveTemplateProps,
  type CustomScene,
  type CustomSceneRuntime,
  type ProposedCommand,
  type TemplateId,
  type VideoToolInput,
} from '@linetest/contracts';
import { evaluateCustomScene } from '@linetest/scene-runtime';
import { placeOverlays } from '../../../domains/media/index.js';
import { buildWorkTemplate } from '../../../domains/templates/index.js';
import type { ToolContext } from '../tool-context.js';
import { expandSceneEdits } from './scene-code-edits.js';

type Input = VideoToolInput<'write_scene'>;
type CustomSceneInput = Input & {
  runtime: CustomSceneRuntime;
  props: CustomScene['props'];
  fileName: string;
  code: string;
  summary: string;
  title: string;
  label: string;
  takeId: string;
};
type PreparedSceneRequest = ReturnType<typeof prepareSceneRequest>;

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

function resolvePlacementOptions(
  templateId: TemplateId,
  meta?: {
    supportsAutoPlacement?: boolean | undefined;
    placementOptions?: readonly string[] | undefined;
  },
): readonly string[] | undefined {
  if (meta?.supportsAutoPlacement && meta.placementOptions?.length) return meta.placementOptions;
  if (isOverlayTemplateId(templateId)) return overlayPlacements(templateId);
  return undefined;
}

function materializeTemplate(
  ctx: ToolContext,
  input: Input,
  templateId: TemplateId,
  clipTitle: string,
) {
  const { variables } = ctx.work;
  const { templates } = ctx.services;
  const { props } = input;
  if (templates?.materializeComponent) {
    const built = templates.materializeComponent({
      templateId,
      clipTitle,
      ...(props && { props }),
      ...(variables && { variables }),
    });
    const meta = templates.resolveComponent?.(templateId);
    return {
      runtime: built.runtime,
      code: built.source,
      durationTicks: built.durationTicks,
      storedProps: CustomSceneSchema.shape.props.parse(built.props),
      placementOptions: resolvePlacementOptions(templateId, meta),
    };
  }
  if (!isSceneTemplateId(templateId)) throw new Error('尚未接入该画件模板：' + templateId);
  const built = buildWorkTemplate(templateId, props, variables, clipTitle);
  return {
    runtime: built.meta.runtime,
    code: built.code,
    durationTicks: built.meta.durationTicks,
    storedProps: built.storedProps,
    placementOptions: resolvePlacementOptions(templateId),
  };
}

function sceneTitle(ctx: ToolContext, input: Input) {
  const { templateId, clipId } = input;
  const existing = ctx.work.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  const name = templateId
    ? ctx.services.templates?.resolveComponent?.(templateId)?.name
    : undefined;
  const title = input.title ?? existing?.title ?? input.label ?? name ?? templateId ?? '自定义画面';
  return { title, label: input.label ?? input.title ?? name ?? title };
}

function defaults(ctx: ToolContext, input: Input) {
  const { title, label } = sceneTitle(ctx, input);
  const { clipId } = input;
  return {
    ...input,
    title,
    label,
    summary: input.summary ?? (clipId ? '更新' : '新增') + '画面「' + title + '」',
    takeId: uniqueTakeIdForClip(ctx, clipId, input.takeId ?? 'original'),
    fileName: input.fileName ?? 'scene-' + randomUUID().slice(0, 8) + '.ts',
  };
}
/** 试跑解析变量，候选保留变量引用。模板和手写源码经过相同的沙箱和暂存流程。 */
export function prepareSceneRequest(ctx: ToolContext, request: Input) {
  const input = expandSceneEdits(ctx, request);
  const fields = defaults(ctx, input);
  const { templateId, title } = fields;
  const built = templateId ? materializeTemplate(ctx, input, templateId, title) : undefined;
  const code = built?.code ?? input.code;
  const runtime = built?.runtime ?? input.runtime;
  if (!code || !runtime) throw new Error('缺少画面源码');
  const storedProps = built?.storedProps ?? input.props ?? {};
  const props = templateId
    ? resolveTemplateProps(templateId, storedProps, ctx.work.variables)
    : storedProps;
  const parsed: CustomSceneInput = {
    ...fields,
    runtime,
    props,
    code,
  };
  return {
    parsed,
    isTemplate: !!templateId,
    resolvedTemplateId: templateId,
    storedProps,
    durationTicks: built?.durationTicks,
    placementOptions: built?.placementOptions,
    explicitPlacement: input.props?.placement !== undefined,
  };
}

function buildSmokeFrame(p: CustomSceneInput, work: ToolContext['work'], stagingPath: string) {
  const portrait = work.aspectRatio === '9:16';
  const timeSec = work.fps.numerator > 0 ? (45 * work.fps.denominator) / work.fps.numerator : 0;
  return {
    clipId: p.clipId ?? 'smoke-preview',
    path: stagingPath,
    runtime: p.runtime,
    frameIndex: 45,
    localFrame: 45,
    totalFrames: 90,
    progress: 0.5,
    timeSec,
    width: portrait ? 1080 : 1920,
    height: portrait ? 1920 : 1080,
    fps: work.fps,
    theme: work.visualTheme,
    props: p.props,
  };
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
  const surface = buildSmokeFrame(p, work, stagingPath);
  if (p.runtime === 'svg') {
    evaluateCustomScene(transpiled, { ...surface, frameIndex: 0, localFrame: 0 });
    return;
  }
  if (inspector.smokeRenderSurface && (p.runtime === 'canvas2d' || p.runtime === 'three')) {
    await inspector.smokeRenderSurface({
      surface: { ...surface, runtime: p.runtime },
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
  options: { stagingPath: string; transpiled: string; commands: ProposedCommand[] },
) {
  const { parsed: p, isTemplate, resolvedTemplateId, storedProps, placementOptions } = prepared;
  if (
    !isTemplate ||
    !resolvedTemplateId ||
    !placementOptions?.length ||
    typeof p.props.placement !== 'string'
  ) {
    return [];
  }
  const entry = {
    compiled: options.transpiled,
    explicit: prepared.explicitPlacement,
    placementOptions,
  };
  const placements = await placeOverlays(
    ctx.editor,
    options.commands,
    new Map([[options.stagingPath, entry]]),
    { analysis: ctx.services.analysis, signal: ctx.request, base: ctx.work },
  );
  if (placements[0]) {
    p.props.placement = placements[0].placement;
    if (storedProps) storedProps.placement = placements[0].placement;
  }
  return placements;
}
