import {
  TICKS_PER_SECOND,
  type Clip,
  type HtmlLayout,
  type ProposedCommand,
  type RationalFps,
  type ResolvedTimeline,
  type TickRange,
  type VideoToolInput,
  type WorkDocument,
} from '@linetest/contracts';
import { tickRangeToFrameBounds } from '@linetest/core';
import {
  evalFrame,
  prepareWorkScenes,
  type PreparedWorkScenes,
  evaluateHtmlCustomScene,
  evaluateHtmlScenePointerClicks,
  type HtmlSceneClick,
  type HtmlSceneDiagnostic,
} from '@linetest/scene-runtime';
import { sha256 } from '../../../infra/media/scene-files.js';
import { synthesizeSfxPreset } from '../../../domains/speech/index.js';
import { planAudioPackage } from './audio-package.js';
import type { ToolContext } from '../tool-context.js';

const MAX_SAMPLES = 24;

/** 优先首尾、中点和点击前后两帧，余量再覆盖正好落在采样时刻的点击。 */
function sampleFrames(total: number, fps: RationalFps, clicks: readonly HtmlSceneClick[]) {
  const frames = new Set([0, total - 1, Math.floor(total / 2)]);
  const pressed = new Set<number>();
  for (const { at } of clicks) {
    // 按运行时的正向换算比较，避开 0.07 * 100 等浮点误差引起的错帧。
    const frame = Math.round((at * fps.numerator) / fps.denominator);
    const time = (frame * fps.denominator) / fps.numerator;
    const before = time < at ? frame : frame - 1;
    const after = time > at ? frame : frame + 1;
    if (before >= 0 && before < total) frames.add(before);
    if (frames.size >= MAX_SAMPLES) break;
    if (after < total) frames.add(after);
    if (time === at && frame < total) pressed.add(frame);
    if (frames.size >= MAX_SAMPLES) break;
  }
  for (const frame of pressed) {
    if (frames.size >= MAX_SAMPLES) break;
    frames.add(frame);
  }
  return [...frames].sort((a, b) => a - b);
}

interface HtmlSampleSize {
  readonly origin: { readonly x: number; readonly y: number };
  readonly width: number;
  readonly height: number;
  readonly durationSec: number;
  readonly props: VideoToolInput<'propose_custom_scene'>['props'];
}

function resolveHtmlSampleSize(
  work: WorkDocument,
  range: TickRange,
  props: VideoToolInput<'propose_custom_scene'>['props'],
  clip?: Clip,
) {
  const portrait = work.aspectRatio === '9:16';
  const {
    x = 0,
    y = 0,
    width = 1,
    height = 1,
    opacity = 1,
  } = {
    ...clip?.transform,
    ...(portrait ? clip?.aspectOverrides['9:16'] : undefined),
  };
  const [widthPx, heightPx] = portrait ? [1080, 1920] : [1920, 1080];
  return {
    opacity,
    size: {
      origin: { x: widthPx * x, y: heightPx * y },
      width: widthPx * width,
      height: heightPx * height,
      durationSec: (range.endTick - range.startTick) / TICKS_PER_SECOND,
      props,
    },
  };
}

// 沿用完整时间轴的锚点解析结果，只准备字幕轨，避免试跑执行其他画面或重复实现分屏。
async function prepareCaptions(ctx: ToolContext, timeline: ResolvedTimeline, opacity: number) {
  if (!ctx.inspector.measureHtml || opacity <= 0) return;
  const tracks = ctx.work.tracks.filter(
    (t) => (t.kind === 'voice' || t.kind === 'cue') && t.clips.length,
  );
  if (tracks.length) return prepareWorkScenes({ ...ctx.work, tracks }, timeline);
}

const TOP_EDGE_MARGIN_PX = 20;
const SIDE_EDGE_MARGIN_PX = 24;

function visibleTextLines(
  layout: HtmlLayout | null,
  viewport: { readonly widthPx: number; readonly heightPx: number },
) {
  return (layout?.textBoxes ?? []).filter(
    (line) =>
      line.width >= 8 &&
      line.height >= 8 &&
      line.x + line.width > 0 &&
      line.y + line.height > 0 &&
      line.x < viewport.widthPx &&
      line.y < viewport.heightPx,
  );
}

/** 提案期检查顶部与左右边沿过近的在画文字，帮助导演首版即留足呼吸边距，减少返修抽帧。 */
function edgeCrowdingDiagnostic(
  lines: ReturnType<typeof visibleTextLines>,
  timeSec: number,
  viewport: { readonly widthPx: number; readonly heightPx: number },
): HtmlSceneDiagnostic | undefined {
  let worst: { selector: string; side: string; gap: number } | undefined;
  for (const line of lines) {
    const checks: Array<[string, number, number]> = [
      ['顶边', line.y, TOP_EDGE_MARGIN_PX],
      ['左边', line.x, SIDE_EDGE_MARGIN_PX],
      ['右边', viewport.widthPx - (line.x + line.width), SIDE_EDGE_MARGIN_PX],
    ];
    for (const [side, gap, limit] of checks) {
      if (gap < 0 || gap >= limit) continue;
      if (!worst || gap < worst.gap) worst = { selector: line.selector, side, gap };
    }
  }
  if (!worst) return undefined;
  return {
    code: 'edge_crowded',
    message: `片段 ${Number(timeSec.toFixed(3))} 秒，「${worst.selector}」距画布${worst.side}仅 ${Math.round(worst.gap)}px，建议四周留出至少 40px 呼吸边距`,
  };
}

interface SampleLayoutStats {
  openingMeasured: boolean;
  openingVisibleCount: number;
  laterMaxVisibleCount: number;
  edgeReported: boolean;
}

function observeSampleLayout(
  stats: SampleLayoutStats,
  measured: HtmlLayout,
  input: {
    readonly localFrame: number;
    readonly fps: RationalFps;
    readonly viewport: { readonly widthPx: number; readonly heightPx: number };
    readonly hasOutOfBounds: boolean;
    readonly hasScrolls: boolean;
    readonly diagnostics: Map<string, HtmlSceneDiagnostic>;
  },
): void {
  const lines = visibleTextLines(measured, input.viewport);
  if (input.localFrame === 0) {
    stats.openingMeasured = true;
    stats.openingVisibleCount = lines.length;
  } else if (lines.length > stats.laterMaxVisibleCount) {
    stats.laterMaxVisibleCount = lines.length;
  }
  if (stats.edgeReported || input.hasOutOfBounds || input.hasScrolls) return;
  const edge = edgeCrowdingDiagnostic(
    lines,
    (input.localFrame * input.fps.denominator) / input.fps.numerator,
    input.viewport,
  );
  if (edge) {
    stats.edgeReported = true;
    input.diagnostics.set(edge.code, edge);
  }
}

interface HtmlSampleRunOptions {
  source: string;
  clipId: string;
  size: HtmlSampleSize;
  startFrame: number;
  totalFrames: number;
  clicks: readonly HtmlSceneClick[];
  captions: PreparedWorkScenes | undefined;
}

async function evaluateSingleHtmlSample(
  ctx: ToolContext,
  options: HtmlSampleRunOptions,
  localFrame: number,
  shared: {
    viewport: { aspectRatio: WorkDocument['aspectRatio']; widthPx: number; heightPx: number };
    stats: SampleLayoutStats;
    diagnostics: Map<string, HtmlSceneDiagnostic>;
  },
): Promise<boolean> {
  const { work, inspector, request } = ctx;
  const frameIndex = options.startFrame + localFrame;
  try {
    const subtitleBands = options.captions
      ? evalFrame(options.captions, frameIndex, shared.viewport).layers.flatMap((layer) =>
          layer.opacity > 0 ? layer.elements.map((element) => element.box) : [],
        )
      : [];
    const context = {
      subtitleBands,
      ...options.size,
      clipId: options.clipId,
      fps: work.fps,
      theme: work.visualTheme,
      frameIndex,
      localFrame,
      totalFrames: options.totalFrames,
      progress: options.totalFrames === 1 ? 1 : localFrame / (options.totalFrames - 1),
    };
    let result = evaluateHtmlCustomScene(options.source, context);
    const needMeasure = Boolean(result.probe && (inspector.measureHtml || result.probe.required));
    const measured =
      needMeasure && result.probe
        ? ((await inspector.measureHtml?.(
            options.source,
            shared.viewport,
            result.probe,
            request,
          )) ?? null)
        : null;
    if (needMeasure) result = evaluateHtmlCustomScene(options.source, context, measured);
    if (measured) {
      observeSampleLayout(shared.stats, measured, {
        localFrame,
        fps: work.fps,
        viewport: shared.viewport,
        hasOutOfBounds: result.diagnostics.some((d) => d.code === 'outside_safe_area'),
        hasScrolls: Boolean(result.probe?.scrolls.length),
        diagnostics: shared.diagnostics,
      });
    }
    for (const item of result.diagnostics) shared.diagnostics.set(item.code + item.message, item);
    return result.diagnostics.some((item) => item.code === 'hidden_opacity');
  } catch (error) {
    throw new Error(
      `界面复刻第 ${frameIndex} 帧试跑失败：${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

async function evaluateHtmlSampleFrames(
  ctx: ToolContext,
  options: HtmlSampleRunOptions,
): Promise<HtmlSceneDiagnostic[]> {
  const portrait = ctx.work.aspectRatio === '9:16';
  const shared = {
    viewport: {
      aspectRatio: ctx.work.aspectRatio,
      widthPx: portrait ? 1080 : 1920,
      heightPx: portrait ? 1920 : 1080,
    },
    diagnostics: new Map<string, HtmlSceneDiagnostic>(),
    stats: {
      openingMeasured: false,
      openingVisibleCount: 0,
      laterMaxVisibleCount: 0,
      edgeReported: false,
    },
  };
  let alwaysTransparent = true;
  for (const localFrame of sampleFrames(options.totalFrames, ctx.work.fps, options.clicks)) {
    // 必须逐帧试跑完整采样集，绝不能因 &&= 短路跳过后续帧（否则漏检后续帧抛错或诊断）。
    const hasHiddenOpacity = await evaluateSingleHtmlSample(ctx, options, localFrame, shared);
    // 净化器逐帧运行，只有所有采样均含零透明度声明才在提案里提示，避免把入场淡入当成错误。
    alwaysTransparent &&= hasHiddenOpacity;
  }
  const { stats, diagnostics } = shared;
  if (
    options.totalFrames > 1 &&
    stats.openingMeasured &&
    stats.openingVisibleCount === 0 &&
    stats.laterMaxVisibleCount >= 2
  ) {
    diagnostics.set('empty_opening', {
      code: 'empty_opening',
      message: '片段 0 秒尚未出现可见文字主体，建议开场即呈现标题或卡片骨架，避免首帧空屏等待',
    });
  }
  return [...diagnostics.values()].filter(
    (item) => item.code !== 'hidden_opacity' || alwaysTransparent,
  );
}

function collectPreviousClickAudioIds(work: WorkDocument, prefix: string): Set<string> {
  const previous = new Set<string>();
  const digest = synthesizeSfxPreset('click').sha256;
  const asset = work.assets.find((a) => a.sha256 === digest);
  if (!asset) return previous;
  for (const track of work.tracks) {
    if (track.kind !== 'audio') continue;
    for (const sound of track.clips) {
      if (!sound.id.startsWith(prefix) || sound.takes.length !== 1) continue;
      const payload = sound.takes[0]?.payload;
      if (payload?.kind === 'media' && payload.assetId === asset.id) previous.add(sound.id);
    }
  }
  return previous;
}

export interface PlanHtmlSceneInput {
  readonly input: VideoToolInput<'propose_custom_scene'>;
  readonly source: string;
  readonly clipId: string;
  readonly newRange: TickRange;
  readonly clip?: Clip | undefined;
}

/** 用与 evalFrame 相同的片段尺寸、解析区间和局部时间试跑，音效和试跑共用静态点击表。 */
export async function planHtmlScene(ctx: ToolContext, options: PlanHtmlSceneInput) {
  const { editor, work } = ctx;
  const { input, source, clipId, newRange, clip } = options;
  const timeline = editor.domain.resolve(work);
  const target = input.clipId ? timeline.clips.find((c) => c.clipId === clipId) : undefined;
  if (input.clipId && (!target || timeline.unresolved.some((c) => c.clipId === clipId)))
    throw new Error('界面复刻的目标片段不存在或起点无法解析');
  const range = target?.range ?? newRange;
  const { startFrame, endFrame } = target ?? tickRangeToFrameBounds(range, work.fps);
  const totalFrames = Math.max(1, endFrame - startFrame);
  const { size, opacity } = resolveHtmlSampleSize(work, range, input.props, clip);
  const clicks = evaluateHtmlScenePointerClicks(source, size);
  const diagnostics = await evaluateHtmlSampleFrames(ctx, {
    captions: await prepareCaptions(ctx, timeline, opacity),
    source,
    clipId,
    size,
    startFrame,
    totalFrames,
    clicks,
  });

  // 返修只替换本镜头自动生成的点击。用户另加的同款音效或已有其他候选的片段要保留。
  const prefix = 'html-click-' + sha256(clipId) + '-';
  const previous = target ? collectPreviousClickAudioIds(work, prefix) : new Set<string>();
  const removals: ProposedCommand[] = Array.from(previous, (id) => ({
    type: 'remove_clip',
    clipId: id,
    closeGap: false,
  }));
  const occupied = timeline.clips.filter((item) => !previous.has(item.clipId));
  const sfx = input.clickSound
    ? clicks.map(({ at }) => ({
        sfxId: 'click' as const,
        startTick: Math.min(range.endTick - 1, range.startTick + Math.round(at * TICKS_PER_SECOND)),
      }))
    : [];
  const { commands, audioDrafts } = planAudioPackage(work, occupied, { sfx }, range.endTick);
  for (const cmd of commands) {
    if (cmd.type === 'add_clip') cmd.clip.id = prefix + cmd.clip.id;
  }
  return {
    diagnostics,
    commands: [...removals, ...commands],
    audioDrafts,
    target: target && clip ? { clipId, range, takeId: clip.activeTakeId } : undefined,
  };
}
