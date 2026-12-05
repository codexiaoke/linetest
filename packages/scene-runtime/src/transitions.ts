import type { TransitionSpec } from '@linetest/contracts';
import type { FrameElement, FrameLayer, PreparedClip } from './frame-types.js';
import { stageBox, fromStageBox, cameraBox } from './placement.js';
import { mixBox, relativeBox } from './geometry.js';
import { mix, sampleEase } from './math-sampling.js';

export interface TransitionFrame {
  spec: Readonly<TransitionSpec>;
  from: PreparedClip;
  to: PreparedClip;
  progress: number;
}
/** 硬切遵循原片段的半开边界；连续剪辑在切点前预显下一镜首帧，已有重叠则使用重叠段。 */
export function transitionAt(
  spec: Readonly<TransitionSpec>,
  from: PreparedClip | undefined,
  to: PreparedClip | undefined,
  tick: number,
): TransitionFrame | undefined {
  if (!from || !to || from.trackId !== to.trackId || spec.kind === 'cut' || !spec.durationTicks)
    return;
  const a = from.timing.range,
    b = to.timing.range;
  if (b.startTick > a.endTick || b.startTick < a.startTick) return;
  const end =
    b.startTick < a.endTick
      ? Math.min(a.endTick, b.endTick, b.startTick + spec.durationTicks)
      : b.startTick;
  const start =
    b.startTick < a.endTick ? b.startTick : Math.max(a.startTick, end - spec.durationTicks);
  if (tick < start || tick >= end) return;
  return { spec, from, to, progress: sampleEase('smooth', (tick - start) / (end - start)) };
}

function matchElements(from: FrameElement[], to: FrameElement[]) {
  const available = new Set(to);
  const paired = new Map<FrameElement, FrameElement>();
  // 显式跨镜头身份优先，剩下的才按本地语义 ID 配对；每个目标只消费一次。
  for (const key of ['morphId', 'id'] as const) {
    for (const a of from) {
      if (paired.has(a) || a[key] === undefined) continue;
      const b = to.find((e) => available.has(e) && e[key] === a[key]);
      if (b) {
        available.delete(b);
        paired.set(a, b);
      }
    }
  }
  return paired;
}
// 将最终画布上的同一目标框反投影到各镜头，以免去镜的推近或旋转被叠算一次。
function placeMorph(
  element: FrameElement,
  layer: FrameLayer,
  box: FrameElement['box'],
  degrees: number,
) {
  const original = element.box;
  element.box = fromStageBox(box, layer);
  element.morph = { stageBox: box, rotationDegrees: degrees - layer.rotationDegrees };
  // 依附元素的圈注与遮挡应跟随变形后的框；图层级特效仍留在原画面位置。
  for (const [i, e] of layer.effects.entries()) {
    if (e.targetElementId !== element.id || !('box' in e)) continue;
    const preceding = layer.effects.slice(0, i);
    const before = cameraBox(original, preceding),
      after = cameraBox(element.box, preceding);
    e.box = relativeBox(after, {
      x: (e.box.x - before.x) / before.width,
      y: (e.box.y - before.y) / before.height,
      width: e.box.width / before.width,
      height: e.box.height / before.height,
    });
  }
}
export function applyTransition(
  t: TransitionFrame,
  from: FrameLayer,
  to: FrameLayer,
  width: number,
) {
  const p = t.progress;
  for (const layer of [from, to]) {
    if (layer.transitionId) (layer.precedingTransitionIds ??= []).push(layer.transitionId);
    layer.transitionId = t.spec.id;
  }
  switch (t.spec.kind) {
    case 'fade':
      from.opacity *= 1 - p;
      to.opacity *= p;
      break;
    case 'push':
      from.offsetX = -p * width;
      to.offsetX = (1 - p) * width;
      break;
    case 'slide':
      to.offsetX = (1 - p) * width;
      break;
    case 'wipe':
      to.wipe = p;
      break;
    case 'semantic_morph': {
      for (const [a, b] of matchElements(from.elements, to.elements)) {
        const box = mixBox(stageBox(a.box, from), stageBox(b.box, to), p);
        const degrees = mix(from.rotationDegrees, to.rotationDegrees, p);
        placeMorph(a, from, box, degrees);
        placeMorph(b, to, box, degrees);
      }
      from.opacity *= 1 - p;
      to.opacity *= p;
      break;
    }
  }
}
