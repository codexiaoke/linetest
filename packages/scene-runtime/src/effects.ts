import { TICKS_PER_SECOND } from '@linetest/contracts';
import { resolveColorGrade } from './color-grade.js';
import type {
  Box,
  FrameEffect,
  FrameLayer,
  MediaClicks,
  Point,
  PreparedClip,
} from './frame-types.js';
import { center, relativeBox } from './geometry.js';
import { clamp, mix, sampleEase } from './math-sampling.js';

import { cameraBox } from './placement.js';

type CameraEffect = Extract<PreparedClip['effects'][number]['effect'], { kind: 'zoom' | 'focus' }>;
/** 从原始时间进度独立采样入场、保持与回拉；零时长段不参与除法。 */
function envelope(effect: CameraEffect, time: number) {
  const enterFraction = effect.enterFraction ?? 0.22;
  const exitFraction = effect.exitFraction ?? 0.22;
  const total = Math.max(1, enterFraction + exitFraction);
  const enter = enterFraction / total;
  const exit = exitFraction / total;
  const ease = effect.kind === 'zoom' ? (effect.easing ?? 'smooth') : 'smooth';
  if (time < enter) return sampleEase(ease, time / enter);
  if (time > 1 - exit) return 1 - sampleEase(ease, (time - (1 - exit)) / exit);
  return 1;
}

type Click = Point & { readonly tick: number };
/** 两个控制点分别沿前后相邻路段的切线，时间只取本次抽帧所在的源刻度。 */
function cursorCoordinate(
  events: readonly Click[],
  tick: number,
  smoothing: number,
): Point | undefined {
  const next = events.findIndex((event) => event.tick > tick);
  const a = next < 0 ? events.at(-1) : events[Math.max(0, next - 1)];
  const b = events[next];
  if (!a || !b || b.tick <= a.tick) return a;
  const prev = events[Math.max(0, next - 2)] ?? a,
    after = events[next + 1] ?? b;
  const t = clamp((tick - a.tick) / (b.tick - a.tick)),
    s = 1 - t;
  function coordinate(k: keyof Point) {
    if (!a || !b) return 0;
    const c1 = mix(mix(a[k], b[k], 1 / 3), a[k] + (b[k] - prev[k]) / 6, smoothing);
    const c2 = mix(mix(a[k], b[k], 2 / 3), b[k] - (after[k] - a[k]) / 6, smoothing);
    return clamp(s * s * s * a[k] + 3 * s * s * t * c1 + 3 * s * t * t * c2 + t * t * t * b[k]);
  }
  return { x: coordinate('x'), y: coordinate('y') };
}
export function evaluateEffects(
  clip: PreparedClip,
  layer: FrameLayer,
  tick: number,
  clicks: MediaClicks,
): FrameEffect[] {
  const effects: FrameEffect[] = [];
  for (const { effect, startTick, endTick, paths } of clip.effects) {
    if (tick < startTick || tick >= endTick) continue;
    const target = layer.elements.find((e) => e.id === effect.targetElementId);
    if (effect.targetElementId !== undefined && !target) continue;
    const base = cameraBox(target?.box ?? layer.box, effects);
    const common = { id: effect.id, ...(target ? { targetElementId: target.id } : {}) };
    const time = (tick - startTick) / (endTick - startTick);
    const region = 'region' in effect ? relativeBox(base, effect.region) : base;
    switch (effect.kind) {
      case 'color_grade':
        effects.push({
          ...common,
          kind: effect.kind,
          preset: effect.preset,
          ...resolveColorGrade(effect),
        });
        break;
      case 'zoom':
        effects.push({
          ...common,
          kind: effect.kind,
          scale: mix(1, effect.scale, envelope(effect, time)),
          center: center(region),
        });
        break;
      case 'focus':
        effects.push({
          ...common,
          kind: effect.kind,
          box: region,
          dim: effect.dim * envelope(effect, time),
        });
        break;
      case 'annotation': {
        // 标注在前段轻快绘制/盖章进场（最多 0.6 秒或总时长的 30%），随后保持完整状态便于观众阅读。
        const duration = Math.max(1, endTick - startTick);
        const enterTicks = Math.max(1, Math.min(TICKS_PER_SECOND * 0.6, duration * 0.3));
        const drawProgress = sampleEase('smooth', clamp((tick - startTick) / enterTicks));
        effects.push({
          ...common,
          kind: effect.kind,
          box: region,
          shape: effect.shape,
          label: effect.label,
          color: effect.color,
          paths,
          progress: drawProgress,
        });
        break;
      }
      case 'privacy':
        effects.push({ ...common, kind: effect.kind, box: region, mode: effect.mode });
        break;
      case 'cursor': {
        const assetId = layer.media?.assetId;
        const byId = (id: string) => (Object.hasOwn(clicks, id) ? clicks[id] : undefined);
        const events = (assetId ? byId(assetId) : undefined) ?? byId(clip.id) ?? [];
        const sorted = events.toSorted((a, b) => a.tick - b.tick);
        const sourceTick = layer.media?.sourceTick ?? tick - clip.timing.range.startTick;
        const position = cursorCoordinate(sorted, sourceTick, effect.smoothing);
        if (!position) break;
        const bounds = layer.media ? cameraBox(layer.media.imageBox, effects) : base;
        const inFrame = (p: Point) => ({
          x: bounds.x + p.x * bounds.width,
          y: bounds.y + p.y * bounds.height,
        });
        const inBox = (p: Point, b: Box) =>
          p.x >= b.x && p.y >= b.y && p.x <= b.x + b.width && p.y <= b.y + b.height;
        const point = inFrame(position);
        const visible = layer.media ? cameraBox(layer.media.visibleBox, effects) : base;
        const ripples = effect.showClicks
          ? sorted.flatMap((e) => {
              const p = (sourceTick - e.tick) / (TICKS_PER_SECOND * 0.45);
              const hit = inFrame(e);
              return p >= 0 && p < 1 && inBox(hit, visible) ? [{ point: hit, progress: p }] : [];
            })
          : [];
        if (inBox(point, visible)) effects.push({ ...common, kind: 'cursor', point, ripples });
        break;
      }
    }
  }
  return effects;
}
