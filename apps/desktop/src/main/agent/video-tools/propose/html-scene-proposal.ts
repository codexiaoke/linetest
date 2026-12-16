import {
  TICKS_PER_SECOND,
  type Clip,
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
  const override = portrait ? clip?.aspectOverrides['9:16'] : undefined;
  const { x = 0, y = 0, width = 1, height = 1, opacity = 1 } = { ...clip?.transform, ...override };
  const widthPx = portrait ? 1080 : 1920;
  const heightPx = portrait ? 1920 : 1080;
  const size = {
    origin: { x: widthPx * x, y: heightPx * y },
    width: widthPx * width,
    height: heightPx * height,
    durationSec: (range.endTick - range.startTick) / TICKS_PER_SECOND,
    props,
  };
  return { size, opacity };
}

// 沿用完整时间轴的锚点解析结果，只准备字幕轨，避免试跑执行其他画面或重复实现分屏。
async function prepareCaptions(ctx: ToolContext, timeline: ResolvedTimeline, opacity: number) {
  if (!ctx.inspector.measureHtml || opacity <= 0) return;
  const tracks = ctx.work.tracks.filter(
    (t) => (t.kind === 'voice' || t.kind === 'cue') && t.clips.length,
  );
  if (tracks.length) return prepareWorkScenes({ ...ctx.work, tracks }, timeline);
}

async function evaluateHtmlSampleFrames(
  ctx: ToolContext,
  options: {
    source: string;
    clipId: string;
    size: HtmlSampleSize;
    startFrame: number;
    totalFrames: number;
    clicks: readonly HtmlSceneClick[];
    captions: PreparedWorkScenes | undefined;
  },
): Promise<HtmlSceneDiagnostic[]> {
  const { work, inspector, request } = ctx;
  const { source, clipId, size, startFrame, totalFrames, clicks } = options;
  const portrait = work.aspectRatio === '9:16';
  const viewport = {
    aspectRatio: work.aspectRatio,
    widthPx: portrait ? 1080 : 1920,
    heightPx: portrait ? 1920 : 1080,
  };
  const diagnostics = new Map<string, HtmlSceneDiagnostic>();
  const samples = sampleFrames(totalFrames, work.fps, clicks);
  let alwaysTransparent = true;
  for (const localFrame of samples) {
    const frameIndex = startFrame + localFrame;
    try {
      const subtitleBands = options.captions
        ? evalFrame(options.captions, frameIndex, viewport).layers.flatMap((layer) =>
            layer.opacity > 0 ? layer.elements.map((element) => element.box) : [],
          )
        : [];
      const context = {
        subtitleBands,
        ...size,
        clipId,
        fps: work.fps,
        theme: work.visualTheme,
        frameIndex,
        localFrame,
        totalFrames,
        progress: totalFrames === 1 ? 1 : localFrame / (totalFrames - 1),
      };
      let result = evaluateHtmlCustomScene(source, context);
      if (result.probe && (inspector.measureHtml || result.probe.required)) {
        const layout =
          (await inspector.measureHtml?.(source, viewport, result.probe, request)) ?? null;
        result = evaluateHtmlCustomScene(source, context, layout);
      }
      // 净化器逐帧运行，只有所有采样均含零透明度声明才在提案里提示，避免把入场淡入当成错误。
      alwaysTransparent &&= result.diagnostics.some((item) => item.code === 'hidden_opacity');
      for (const item of result.diagnostics) diagnostics.set(item.code + item.message, item);
    } catch (error) {
      throw new Error(
        `界面复刻第 ${frameIndex} 帧试跑失败：${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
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
