import { isDeepStrictEqual } from 'node:util';
import { VideoToolSchemas, type RationalFps, type VideoToolInput } from '@linetest/contracts';
import { frameToTickRange, secToTicks, tickRangeToFrameBounds, ticksToSec } from '@linetest/core';
import type { WorkEditor } from '../../domains/work/index.js';

type Scope = NonNullable<VideoToolInput<'delegate_task'>['recheck']>;
type Window = ReturnType<typeof recheckWindow>;

// 与 rangeSec 分镜同用按帧起点取样的半开区间。不能让越界的旧时间码被预览器夹到末帧后误算命中。
function recheckWindow(rangeSec: [number, number], fps: RationalFps, total: number) {
  const startTick = secToTicks(rangeSec[0]);
  const endTick = secToTicks(rangeSec[1]);
  if (startTick >= endTick) throw new Error('复查时间过短，请包含完整动作');
  const { startFrame, endFrame } = tickRangeToFrameBounds({ startTick, endTick }, fps);
  if (endFrame > total || startFrame === endFrame)
    throw new Error('复查时段超出新版时间轴或没有画面帧，请按新版重新定位');
  const pad = Math.max(1, Math.ceil(fps.numerator / (4 * fps.denominator)));
  const left = Math.max(0, startFrame - pad);
  const right = Math.min(total, endFrame + pad);
  const context = [startFrame - 1, Math.floor((startFrame + endFrame - 1) / 2), endFrame]
    .filter((index) => index >= 0 && index < total)
    .map((index) => ticksToSec(frameToTickRange(index, fps).startTick));
  return { rangeSec, startFrame, endFrame, left, right, context };
}

// 同批最多两处，每处一张衔接全景、一张可放大的动作拼图。两处时 2 × (3 + 5) 正好 16 帧。
function requestsFor(windows: Window[], target: Omit<Scope, 'rangesSec'>) {
  const requests = [];
  for (let index = 0; index < windows.length; index += 2) {
    const pair = windows.slice(index, index + 2);
    const batch = pair.flatMap(({ context, rangeSec }) => [
      { atSec: context },
      { rangeSec, sampleCount: pair.length === 1 ? 9 : 5 },
    ]);
    requests.push({ ...target, batch });
  }
  return requests;
}

// 区间内至少看到开始、过程和结束，极短区间取全部。两侧各核对附近一帧，片头片尾没有的一侧豁免。
function covered(window: Window, frames: Set<number>) {
  const { startFrame, endFrame, left, right } = window;
  const indices = [...frames];
  const has = (from: number, to: number) => indices.some((f) => f >= from && f < to);
  if (left < startFrame && !has(left, startFrame)) return false;
  if (right > endFrame && !has(endFrame, right)) return false;
  const span = endFrame - startFrame;
  const parts = Math.min(3, span);
  for (let i = 0; i < parts; i++) {
    if (
      !has(
        startFrame + Math.floor((i * span) / parts),
        startFrame + Math.floor(((i + 1) * span) / parts),
      )
    )
      return false;
  }
  return true;
}

/** 每次委派只保存实际送图的帧号。历史文字、素材帧、文件路径以及无图回执均不能证明新版本已看过。 */
export function planRecheck(scope: Scope, fps: RationalFps, total: number) {
  const { rangesSec, ...target } = scope;
  const windows = rangesSec.map((range) => recheckWindow(range, fps, total));
  const frames = new Set<number>();
  let mixed = false;
  return {
    requests: requestsFor(windows, target),
    observe(value: unknown) {
      const result = VideoToolSchemas.preview_canvas.output.safeParse(value).data;
      if (!result || !('frames' in result) || result.imageNotice) return;
      if (!result.contactSheet && !result.sheets && !result.frames.every((f) => f.image)) return;
      if (
        result.cardId !== target.cardId ||
        result.planId !== target.planId ||
        result.aspectRatio !== target.aspectRatio
      ) {
        mixed = true;
        return;
      }
      for (const frame of result.frames) frames.add(frame.frameIndex);
    },
    notice() {
      if (mixed) return '【复查混用了不同投影或画幅，无法确认】';
      const missing = windows
        .filter((w) => !covered(w, frames))
        .map((w) => w.rangeSec.join('–') + ' 秒');
      return missing.length
        ? '【复查证据不足，' + missing.join('、') + ' 的动作或前后衔接未核全，不能判为通过】'
        : '';
    },
  };
}

/** 不复用上一版画面。待审方案可能在复查中换卡，即使正式作品未变也须重新核对投影。 */
export function prepareRecheck(editor: WorkEditor, scope: Scope) {
  const base = editor.repo.work;
  const projection = () =>
    scope.cardId || scope.planId ? editor.previewProjection(scope) : undefined;
  const before = projection();
  const work = before?.work ?? base;
  const total = editor.domain.resolve(work).clips.reduce((n, c) => Math.max(n, c.endFrame), 0);
  const target = { ...scope, aspectRatio: scope.aspectRatio ?? work.aspectRatio };
  const plan = planRecheck(target, work.fps, total);
  return {
    observe: plan.observe,
    prompt: [
      '【增量复查】只看新版指定时段和衔接。按下列参数调用 preview_canvas，每行一次，保留 atSec 全景，在 rangeSec 组按需补 region。无须重扫全片。',
      ...plan.requests.map((request) => JSON.stringify(request)),
    ].join('\n'),
    notice() {
      try {
        const after = projection();
        if (
          editor.repo.work === base &&
          isDeepStrictEqual(before?.work, after?.work) &&
          isDeepStrictEqual(before?.stagedSources, after?.stagedSources)
        )
          return plan.notice();
      } catch {
        // 待审卡在抽帧后被撤回或接受，旧结论不能当作当前版本的验收。
      }
      return '【复查期间目标版本已变化或失效，无法确认】';
    },
  };
}
