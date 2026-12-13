import {
  TICKS_PER_SECOND,
  type Clip,
  type ProposedCommand,
  type RationalFps,
  type TickRange,
  type VideoToolInput,
} from '@linetest/contracts';
import { tickRangeToFrameBounds } from '@linetest/core';
import {
  evaluateHtmlCustomScene,
  evaluateHtmlScenePointerClicks,
  type HtmlSceneClick,
  type HtmlSceneDiagnostic,
} from '@linetest/scene-runtime';
import { sha256 } from '../scene-files.js';
import { synthesizeSfxPreset } from '../sfx-synth.js';
import { planAudioPackage } from './audio-package.js';
import type { ToolContext } from './tool-context.js';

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

/** 用与 evalFrame 相同的片段尺寸、解析区间和局部时间试跑，音效和试跑共用静态点击表。 */
export async function planHtmlScene(
  { editor, work, inspector, request }: ToolContext,
  input: VideoToolInput<'propose_custom_scene'>,
  source: string,
  clipId: string,
  newRange: TickRange,
  clip?: Clip,
) {
  const { fps, aspectRatio } = work;
  const timeline = editor.domain.resolve(work);
  const target = input.clipId ? timeline.clips.find((c) => c.clipId === clipId) : undefined;
  if (input.clipId && (!target || timeline.unresolved.some((c) => c.clipId === clipId)))
    throw new Error('界面复刻的目标片段不存在或起点无法解析');
  const range = target?.range ?? newRange;
  const { startFrame, endFrame } = target ?? tickRangeToFrameBounds(range, fps);
  const totalFrames = Math.max(1, endFrame - startFrame);
  const portrait = aspectRatio === '9:16';
  const override = portrait ? clip?.aspectOverrides['9:16'] : undefined;
  const size = {
    width: (portrait ? 1080 : 1920) * (override?.width ?? clip?.transform?.width ?? 1),
    height: (portrait ? 1920 : 1080) * (override?.height ?? clip?.transform?.height ?? 1),
    durationSec: (range.endTick - range.startTick) / TICKS_PER_SECOND,
    props: input.props,
  };
  const clicks = evaluateHtmlScenePointerClicks(source, size);
  const diagnostics = new Map<string, HtmlSceneDiagnostic>();
  for (const localFrame of sampleFrames(totalFrames, fps, clicks)) {
    const frameIndex = startFrame + localFrame;
    try {
      const context = {
        ...size,
        clipId,
        fps,
        theme: work.visualTheme,
        frameIndex,
        localFrame,
        totalFrames,
        progress: totalFrames === 1 ? 1 : localFrame / (totalFrames - 1),
      };
      let result = evaluateHtmlCustomScene(source, context);
      if (result.probe && (inspector.measureHtml || result.probe.required)) {
        const viewport = {
          aspectRatio,
          widthPx: portrait ? 1080 : 1920,
          heightPx: portrait ? 1920 : 1080,
        };
        const layout =
          (await inspector.measureHtml?.(source, viewport, result.probe, request)) ?? null;
        result = evaluateHtmlCustomScene(source, context, layout);
      }
      for (const item of result.diagnostics) diagnostics.set(item.code + item.message, item);
    } catch (error) {
      throw new Error(
        `界面复刻第 ${frameIndex} 帧试跑失败：${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }

  // 返修只替换本镜头自动生成的点击。用户另加的同款音效或已有其他候选的片段要保留。
  const prefix = 'html-click-' + sha256(clipId) + '-';
  const previous = new Set<string>();
  if (target) {
    const digest = synthesizeSfxPreset('click').sha256;
    const asset = work.assets.find((a) => a.sha256 === digest);
    for (const track of work.tracks) {
      if (track.kind !== 'audio' || !asset) continue;
      for (const sound of track.clips) {
        if (!sound.id.startsWith(prefix) || sound.takes.length !== 1) continue;
        const payload = sound.takes[0]?.payload;
        if (payload?.kind === 'media' && payload.assetId === asset.id) previous.add(sound.id);
      }
    }
  }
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
    diagnostics: [...diagnostics.values()],
    commands: [...removals, ...commands],
    audioDrafts,
    target: target && clip ? { clipId, range, takeId: clip.activeTakeId } : undefined,
  };
}
