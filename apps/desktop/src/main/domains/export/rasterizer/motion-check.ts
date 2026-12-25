import { transitionWindow, type MotionInspection } from '@linetest/contracts';
import { tickRangeToFrameBounds } from '@linetest/core';
import type { FrameViewport, PreparedWorkScenes } from '@linetest/scene-runtime';
import type { MotionInspectionInput } from '../../../infra/ports.js';
import type { prepareOffscreenFrames } from './frame-loader.js';
import {
  analyzeMotionPacing,
  detectLocalFlash,
  pacingStepFrames,
  type LocalFlashCandidate,
  type PacingSample,
} from './motion-pacing.js';
import type { FrameRasterizer } from './types.js';

// 只检测整幅画面的大面积变化，长边 192 像素可把 1080p 逐帧回读量降到百分之一。
const MOTION_EDGE = 192;
// 忽略抗锯齿和压缩噪声，亮度差严格超过 24 个灰阶才计入面积。
const LUMA_THRESHOLD = 24;
// 忽略小范围细节，达到整屏一成才值得提示。
const MIN_CHANGED_RATIO = 0.1;
// 两侧各五对帧估计局部运动水平，中位数不易被邻近的另一次突变拉高。
const NEIGHBOR_PAIRS = 5;
// 至少达到周围运动的四倍，避免把匀速移动的大物体当成跳变。
const SPIKE_FACTOR = 4;

/** 固定与作品同向的低分辨率视口，不受视频小样的尺寸设置影响。 */
export function motionViewport(aspectRatio: FrameViewport['aspectRatio']): FrameViewport {
  const short = Math.round((MOTION_EDGE * 9) / 16);
  return aspectRatio === '16:9'
    ? { aspectRatio, widthPx: MOTION_EDGE, heightPx: short }
    : { aspectRatio, widthPx: short, heightPx: MOTION_EDGE };
}

/** Electron 回读 BGRA。逐像素覆盖上一帧灰度，整段只保留一幅灰度图和每对帧的比例。 */
export function updateLuma(previous: Uint8Array, bgra: Buffer): number {
  if (bgra.length !== previous.length * 4) throw new Error('体检位图尺寸不匹配');
  let changed = 0;
  for (let i = 0; i < previous.length; i++) {
    const offset = i * 4;
    const b = bgra.readUInt8(offset);
    const g = bgra.readUInt8(offset + 1);
    const r = bgra.readUInt8(offset + 2);
    const gray = Math.round((299 * r + 587 * g + 114 * b) / 1000);
    if (Math.abs(gray - (previous[i] ?? 0)) > LUMA_THRESHOLD) changed++;
    previous[i] = gray;
  }
  return changed / previous.length;
}

// 合成帧区间是左闭右开，但差分跨两帧，后帧恰为 endFrame 时仍包含转场末帧。
function transitionPairs(work: PreparedWorkScenes, startFrame: number) {
  const timings = new Map(work.clips.map((clip) => [clip.id, clip.timing]));
  return work.transitions.flatMap((spec) => {
    const window = transitionWindow(
      spec,
      timings.get(spec.fromClipId),
      timings.get(spec.toClipId),
      work.fps,
    );
    if (!window) return [];
    const bounds = tickRangeToFrameBounds(window, work.fps);
    if (bounds.startFrame === bounds.endFrame) return [];
    return [{ first: bounds.startFrame - startFrame - 1, last: bounds.endFrame - startFrame - 1 }];
  });
}

function median(neighbors: readonly number[]) {
  const mid = Math.floor(neighbors.length / 2);
  const high = neighbors[mid] ?? 0;
  return neighbors.length % 2 ? high : ((neighbors[mid - 1] ?? 0) + high) / 2;
}

function isJump(
  ratios: readonly number[],
  index: number,
  window?: { first: number; last: number },
) {
  const ratio = ratios[index] ?? 0;
  // 只比较同一转场内可见的帧对，避免窗口外的静帧压低正常运动的参照。
  const start = Math.max(0, index - NEIGHBOR_PAIRS, window?.first ?? 0);
  const end = Math.min(index + NEIGHBOR_PAIRS, window?.last ?? ratios.length - 1);
  const neighbors = ratios
    .slice(start, index)
    .concat(ratios.slice(index + 1, end + 1))
    .sort((a, b) => a - b);
  // 按前镜体检可能只读到进入帧对。没有同窗参照时仅提示四成以上的大变化，
  // 仅一两对时取最大值，防止单个静止端点把正常运动误判为尖峰。
  if (window && !neighbors.length) return ratio >= MIN_CHANGED_RATIO * SPIKE_FACTOR;
  const reference = window && neighbors.length <= 2 ? Math.max(...neighbors) : median(neighbors);
  // 边界若持续每帧变化三成，整屏换画也达不到四倍。仅在近整屏且翻倍时补报，
  // 避免把幅度与转场本身相近的首尾运动当成换画。
  if (window && (index === window.first || index === window.last) && ratio >= 0.8)
    return ratio >= reference * 2;
  return ratio >= reference * SPIKE_FACTOR;
}

type Clip = PreparedWorkScenes['clips'][number];

function ownerAt(clips: readonly Clip[], frame: number, preferred?: string) {
  const active = clips.filter((c) => c.timing.startFrame <= frame && frame < c.timing.endFrame);
  return (
    active.find((c) => c.id === preferred) ??
    active.find((c) => c.trackKind === 'main') ??
    active.find((c) => c.trackKind === 'overlay') ??
    active[0]
  );
}

function hardCutAt(work: PreparedWorkScenes, frame: number) {
  const to = work.clips.find((c) => c.trackKind === 'main' && c.timing.startFrame === frame);
  if (!to) return;
  const from = work.clips.find((c) => c.trackId === to.trackId && c.timing.endFrame === frame);
  if (!from) return;
  const transition = work.transitions.some(
    (t) =>
      t.fromClipId === from.id && t.toClipId === to.id && t.kind !== 'cut' && t.durationTicks > 0,
  );
  if (!transition) return { fromClipId: from.id, toClipId: to.id };
}

/** 第 i 对差分对应后帧 startFrame + i + 1，片段内时间与代码画面的 localFrame 同源。 */
export function classifyMotion(
  work: PreparedWorkScenes,
  input: Pick<MotionInspectionInput, 'startFrame' | 'clipId'>,
  ratios: readonly number[],
): Pick<MotionInspection, 'jumps' | 'cuts'> {
  const jumps: MotionInspection['jumps'] = [];
  const cuts: MotionInspection['cuts'] = [];
  const seconds = (frame: number) => (frame * work.fps.denominator) / work.fps.numerator;
  const visual = work.clips.filter((c) => c.trackKind !== 'audio');
  const windows = transitionPairs(work, input.startFrame);
  ratios.forEach((ratio, index) => {
    if (ratio < MIN_CHANGED_RATIO) return;
    const frame = input.startFrame + index + 1;
    const event = { atSec: seconds(frame), changedPct: Math.round(ratio * 10000) / 100 };
    const cut = hardCutAt(work, frame);
    // 片段接口只有单侧邻居，持续运动会掩盖真实切点。因此仅对目标片段的主轨硬切免去倍数判断。
    const boundaryCut = cut && (cut.fromClipId === input.clipId || cut.toClipId === input.clipId);
    const window = cut
      ? undefined
      : windows.find(({ first, last }) => first <= index && index <= last);
    if (!boundaryCut && !isJump(ratios, index, window)) return;
    if (cut) {
      cuts.push({ ...event, ...cut });
      return;
    }
    // 画面消失进入空档时，定位到消失的前镜末端。
    const clip = ownerAt(visual, frame, input.clipId) ?? ownerAt(visual, frame - 1, input.clipId);
    if (clip)
      jumps.push({ ...event, clipId: clip.id, localSec: seconds(frame - clip.timing.startFrame) });
  });
  return { jumps, cuts };
}

function formatLocalFlashes(
  work: PreparedWorkScenes,
  preferredClipId: string | undefined,
  candidates: readonly LocalFlashCandidate[],
  flaggedFrames: ReadonlySet<number>,
): NonNullable<MotionInspection['localFlashes']> {
  const seconds = (frame: number) => (frame * work.fps.denominator) / work.fps.numerator;
  const visual = work.clips.filter((c) => c.trackKind !== 'audio');
  const results: NonNullable<MotionInspection['localFlashes']> = [];
  for (const item of candidates) {
    if (flaggedFrames.has(item.frame)) continue;
    const clip = ownerAt(visual, item.frame, preferredClipId);
    if (!clip) continue;
    results.push({
      atSec: seconds(item.frame),
      clipId: clip.id,
      localSec: seconds(item.frame - clip.timing.startFrame),
      region: item.region,
    });
    if (results.length >= 12) break;
  }
  return results;
}

/** 全程用抽检权限读取素材，直接抓取合成后的位图，避免逐帧编解码 PNG。 */
export async function checkMotion(
  scenes: Awaited<ReturnType<typeof prepareOffscreenFrames>>,
  input: MotionInspectionInput,
  rasterizer: FrameRasterizer,
  signal: AbortSignal,
) {
  if (!rasterizer.captureRaw) throw new Error('离屏窗口不支持体检位图');
  const { widthPx, heightPx } = motionViewport(input.aspectRatio);
  const previous = new Uint8Array(widthPx * heightPx);
  let beforePrev: Uint8Array | undefined;
  let prevCopy: Uint8Array | undefined;
  const ratios: number[] = [];
  const flashCandidates: LocalFlashCandidate[] = [];
  const pacingSamples: PacingSample[] = [];
  const step = pacingStepFrames(scenes.prepared.fps);
  const frameSec = (f: number) =>
    (f * scenes.prepared.fps.denominator) / scenes.prepared.fps.numerator;
  for (let frame = input.startFrame; frame < input.endFrame; frame++) {
    signal.throwIfAborted();
    const evaluated = await scenes.evaluateAt(frame, 'inspect', rasterizer.callPage);
    const missing = evaluated.issues.find((issue) => issue.kind === 'media_decode_failed');
    if (missing) throw new Error(missing.message);
    const plan = await evaluated.renderInlinePlan();
    const raw = await rasterizer.captureRaw(
      plan?.html ?? (await evaluated.renderHtml()),
      plan?.surfaces,
    );
    signal.throwIfAborted();
    const ratio = updateLuma(previous, Buffer.isBuffer(raw) ? raw : raw.bytes);
    if (frame > input.startFrame) ratios.push(ratio);
    const currentCopy = previous.slice();
    if (beforePrev && prevCopy) {
      const region = detectLocalFlash(beforePrev, prevCopy, currentCopy, {
        width: widthPx,
        height: heightPx,
      });
      if (region) flashCandidates.push({ frame: frame - 1, region });
    }
    beforePrev = prevCopy;
    prevCopy = currentCopy;
    if ((frame - input.startFrame) % step === 0) {
      pacingSamples.push({ frame, timeSec: frameSec(frame), luma: currentCopy });
    }
  }
  const base = classifyMotion(scenes.prepared, input, ratios);
  const flagged = new Set<number>([
    ...base.jumps.map((j) =>
      Math.round((j.atSec * scenes.prepared.fps.numerator) / scenes.prepared.fps.denominator),
    ),
    ...base.cuts.map((c) =>
      Math.round((c.atSec * scenes.prepared.fps.numerator) / scenes.prepared.fps.denominator),
    ),
  ]);
  const localFlashes = formatLocalFlashes(scenes.prepared, input.clipId, flashCandidates, flagged);
  const pacing = analyzeMotionPacing(pacingSamples, { width: widthPx, height: heightPx });
  return {
    ...base,
    ...(localFlashes.length ? { localFlashes } : {}),
    ...(pacing ? { pacing } : {}),
  };
}
