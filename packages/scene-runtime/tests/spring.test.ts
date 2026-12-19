import { expect, it } from 'vitest';
import type { TransitionSpec } from '@linetest/contracts';
import { MOTION_TOOLKIT, evalFrame, prepareWorkScenes, sampleSpring } from '../src/index.js';
import { clip, wide, timelineFor, workFor, track } from './fixtures.js';

const { spring, measureSpring, interpolate } = MOTION_TOOLKIT;

it('秒级弹簧按时长落定，反向映射可乱序采样，旧调用仍按毫秒', () => {
  const options = { from: 30, to: -20, durationSec: 0.5 };
  expect(spring(1, 2, options)).toBe(30);
  expect(spring(2, 2, options)).toBe(30);
  expect(spring(2.5, 2, options)).toBe(-20);
  expect(spring(10, 2, options)).toBe(-20);
  expect(spring(2.25, 2, options)).toBeCloseTo(30 - 50 * spring(measureSpring() / 2, 0));
  expect(spring(0.3, 0.1, { durationSec: 0.2 })).toBe(1);
  expect(spring(2, 2, { durationSec: 0 })).toBe(1);
  expect(spring(230, { stiffness: 140 })).toBe(sampleSpring(230, { stiffness: 140 }));
  expect(spring(230)).toBe(sampleSpring(230));
  expect(() => measureSpring({ mass: 0 })).toThrow(RangeError);
  expect(() => spring(0, 0, { durationSec: -1 })).toThrow(RangeError);
});

it.each([
  ['gentle', 1],
  ['snappy', 1.0152],
  ['bouncy', 1.163],
] as const)('%s 首峰符合预设，落定后自然误差不超过 0.5%%', (preset, peak) => {
  const settle = measureSpring({ preset });
  const values = Array.from({ length: 1001 }, (_, i) =>
    spring(i / 1000, 0, { preset, durationSec: 1 }),
  );
  expect(Math.max(...values)).toBeCloseTo(peak, 4);
  for (let i = 0; i < 100; i++) {
    expect(Math.abs(1 - spring(settle + i / 100, 0, { preset }))).toBeLessThanOrEqual(0.005);
  }
});

it('自定义过阻尼按慢根收敛，临界附近连续', () => {
  for (const damping of [19.99999, 20, 20.00001, 80]) {
    const settle = measureSpring({ damping });
    expect(spring(settle, 0, { damping })).toBeGreaterThanOrEqual(0.995);
    expect(spring(settle, 0, { damping })).toBeLessThanOrEqual(1);
  }
});

it('分段插值逐段缓动，边界默认夹住，也可线性外推', () => {
  const x = [1, 3, 4];
  const y = [10, 30, 0];
  const ease = ['easeOutCubic', 'linear'] as const;
  expect(interpolate(2, x, y, { ease })).toBe(27.5);
  expect(interpolate(3.5, x, y, { ease })).toBe(15);
  expect(interpolate(3.5, x, y, { ease: 'snappy' })).toBe(3.75);
  expect(interpolate(0, x, y)).toBe(10);
  expect(interpolate(5, x, y)).toBe(0);
  expect(interpolate(0, x, y, { clamp: false })).toBe(0);
  expect(interpolate(5, x, y, { clamp: false, ease })).toBe(-30);
  for (const invalid of [[1], [1, 2], [1, 2, 2], [1, 3, 2], [1, 2, Infinity]]) {
    expect(() => interpolate(0, invalid, y)).toThrow(RangeError);
  }
  expect(() => interpolate(0, x, y, { ease: ['linear'] })).toThrow(RangeError);
});

async function transition(kind: TransitionSpec['kind'], frames: number) {
  const shot = (id: string, start: number, end: number) =>
    clip(id, { kind: 'primitive_scene', objects: [], actions: [] }, start, end);
  const work = workFor(track('main', shot('a', 0, 120000), shot('b', 120000, 300000)));
  work.transitions = [
    {
      kind,
      easing: 'spring',
      id: 't',
      fromClipId: 'a',
      toClipId: 'b',
      durationTicks: frames * 2000,
    },
  ];
  const prepared = await prepareWorkScenes(work, timelineFor(work));
  return (offset: number) => evalFrame(prepared, 60 + offset, wide).layers;
}

it.each(['push', 'slide', 'whip_pan'] as const)(
  '%s 随窗口缩放，末帧归位，回弹有足够补边',
  async (kind) => {
    const short = await transition(kind, 12);
    const long = await transition(kind, 60);
    for (let i = 0; i < 11; i++) {
      expect(short(i)[1]?.offsetX).toBe(long(i * 5)[1]?.offsetX);
    }
    for (const layer of [short(11)[1], long(59)[1]]) {
      expect(layer?.offsetX).toBeCloseTo(0, 12);
      expect(layer?.transitionScale).toBe(1);
    }
    const incoming = long(43)[1];
    if (!incoming) throw Error('缺少后镜');
    const overshoot = -incoming.offsetX / wide.widthPx;
    expect(overshoot).toBeGreaterThan(0);
    expect(overshoot).toBeLessThanOrEqual(0.03);
    expect(incoming.transitionScale).toBeGreaterThanOrEqual(1 + 2 * overshoot);
  },
);

it.each(['fade', 'blur_dissolve', 'wipe', 'zoom_through'] as const)(
  '%s 权重单调且末帧严格落定',
  async (kind) => {
    const sample = await transition(kind, 30);
    let previous = 0;
    for (let i = 0; i < 30; i++) {
      const layer = sample(i)[1];
      if (!layer) throw Error('缺少后镜');
      const value = kind === 'wipe' ? layer.wipe : layer.opacity;
      expect(value).toBeGreaterThanOrEqual(previous);
      expect(value).toBeLessThanOrEqual(1);
      previous = value;
    }
    expect(previous).toBe(1);
  },
);
