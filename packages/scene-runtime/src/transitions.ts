import type { TransitionSpec } from '@linetest/contracts';
import type {
  FrameElement,
  FrameLayer,
  FrameViewport,
  PreparedClip,
  TransitionOverlay,
} from './frame-types.js';
import { stageBox, fromStageBox, cameraBox } from './placement.js';
import { mixBox, relativeBox } from './geometry.js';
import { mix, sampleEase, sampleSpring } from './math-sampling.js';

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
  const elapsed = (tick - start) / (end - start);
  // 支持显式曲线（smooth/snappy/spring）；省略时胶片光效/模糊/穿屏用原包络，原有转场沿用平滑进度。
  let progress: number;
  if (spec.easing === 'snappy') {
    progress = sampleEase('snappy', elapsed);
  } else if (spec.easing === 'smooth') {
    progress = sampleEase('smooth', elapsed);
  } else if (spec.easing === 'spring') {
    // 确定性弹簧采样（总程 650ms 等效映射），末帧严格落稳到 1。
    progress =
      elapsed >= 0.999
        ? 1
        : Math.max(0, Math.min(1.06, sampleSpring(elapsed * 650, { stiffness: 170, damping: 20 })));
  } else {
    progress = ['whip_pan', 'blur_dissolve', 'light_leak', 'film_flash', 'zoom_through'].includes(
      spec.kind,
    )
      ? elapsed
      : sampleEase('smooth', elapsed);
  }
  return { spec, from, to, progress };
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
  { widthPx: width, heightPx: height }: FrameViewport,
): TransitionOverlay | undefined {
  const p = t.progress;
  const clampedP = Math.max(0, Math.min(1, p));
  for (const layer of [from, to]) {
    if (layer.transitionId) (layer.precedingTransitionIds ??= []).push(layer.transitionId);
    layer.transitionId = t.spec.id;
  }
  switch (t.spec.kind) {
    case 'light_leak':
    case 'blur_dissolve':
    case 'fade':
      from.opacity *= 1 - clampedP;
      to.opacity *= clampedP;
      if (t.spec.kind === 'light_leak') {
        return {
          kind: 'light_leak',
          color: '#ff9642',
          opacity: 0.88 * Math.sin(Math.PI * clampedP),
          progress: clampedP,
        };
      }
      if (t.spec.kind === 'blur_dissolve') {
        const radius = Math.min(width, height) * 0.018;
        from.transitionBlur = { x: radius * clampedP, y: radius * clampedP };
        to.transitionBlur = { x: radius * (1 - clampedP), y: radius * (1 - clampedP) };
        to.transitionScale *= mix(1.03, 1, clampedP);
      }
      break;
    case 'whip_pan':
    case 'push':
    case 'slide': {
      const direction = t.spec.direction ?? 'left';
      const horizontal = direction === 'left' || direction === 'right';
      const offset = horizontal ? 'offsetX' : 'offsetY';
      const distance =
        (horizontal ? width : height) * (direction === 'left' || direction === 'up' ? -1 : 1);
      let travel = p;
      if (t.spec.kind === 'whip_pan') {
        // 四次缓入缓出使两镜在切点同速掠过，模糊轴始终与画布上的运动方向一致。
        travel = p < 0.5 ? 8 * p ** 4 : 1 - 8 * (1 - p) ** 4;
        const peak = Math.sin(Math.PI * p) ** 2;
        const radius = Math.round(Math.min(width, height) * 0.028 * peak);
        for (const layer of [from, to]) {
          layer.transitionBlur = horizontal ? { x: radius, y: 0 } : { x: 0, y: radius };
          layer.transitionScale *= 1 + 0.03 * peak;
        }
      }
      if (t.spec.kind !== 'slide') from[offset] = travel * distance;
      to[offset] = (travel - 1) * distance;
      break;
    }
    case 'wipe': {
      const direction = t.spec.direction ?? 'right';
      const horizontal = direction === 'left' || direction === 'right';
      to.wipe = clampedP;
      to.wipeRect = {
        x: direction === 'left' ? width * (1 - clampedP) : 0,
        y: direction === 'up' ? height * (1 - clampedP) : 0,
        width: horizontal ? width * clampedP : width,
        height: horizontal ? height : height * clampedP,
      };
      break;
    }
    case 'zoom_dissolve':
      from.transitionScale *= mix(1, 1.08, p);
      to.transitionScale *= mix(1.06, 1, p);
      from.opacity *= 1 - p;
      to.opacity *= p;
      break;
    case 'zoom_through': {
      // 四次缓入缓出让前镜顺势放大、后镜同向加速入画并磁吸落稳，中段伴随柔焦掩盖接缝。
      const travel = p < 0.5 ? 8 * p ** 4 : 1 - 8 * (1 - p) ** 4;
      const peak = Math.sin(Math.PI * p) ** 2;
      const radius = Math.round(Math.min(width, height) * 0.014 * peak);
      const reverse = t.spec.direction === 'down' || t.spec.direction === 'right';
      if (reverse) {
        from.transitionScale *= mix(1, 0.84, travel);
        to.transitionScale *= mix(1.22, 1, travel);
      } else {
        from.transitionScale *= mix(1, 1.24, travel);
        to.transitionScale *= mix(0.84, 1, travel);
      }
      from.opacity *= 1 - travel;
      to.opacity *= travel;
      if (radius > 0) {
        from.transitionBlur = { x: radius, y: radius };
        to.transitionBlur = { x: radius, y: radius };
      }
      break;
    }
    case 'film_flash': {
      // 以实际转场时长的 35% 为快门切点，切换底图时高光最亮，之后逐渐回落。
      const peakAt = 0.35;
      const pulse = p < peakAt ? p / peakAt : (1 - p) / (1 - peakAt);
      const visible = p < peakAt ? from : to;
      const hidden = p < peakAt ? to : from;
      hidden.opacity = 0;
      visible.transitionScale *= mix(1, 1.04, pulse);
      return { kind: 'film_flash', color: '#fff7e8', opacity: 0.92 * pulse, progress: p };
    }
    case 'dip_black':
    case 'dip_white':
      // 半程处遮罩完全不透明，此时切换底下的镜头。
      if (p < 0.5) to.opacity = 0;
      else from.opacity = 0;
      return {
        color: t.spec.kind === 'dip_black' ? '#000000' : '#ffffff',
        opacity: 1 - Math.abs(2 * p - 1),
      };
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
