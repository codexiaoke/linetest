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

const rates = [24, 25, 30, 60, 24000, 30000, 60000].map((numerator) => ({
  numerator,
  denominator: numerator > 1000 ? 1001 : 1,
}));

async function transition(
  kind: TransitionSpec['kind'],
  durationTicks: number,
  fps: (typeof rates)[number],
) {
  const shot = (id: string, start: number, end: number) =>
    clip(id, { kind: 'primitive_scene', objects: [], actions: [] }, start, end);
  const work = workFor(track('main', shot('a', 0, 120000), shot('b', 120000, 300000)));
  work.fps = fps;
  work.transitions = [
    { kind, easing: 'spring', id: 't', fromClipId: 'a', toClipId: 'b', durationTicks },
  ];
  const timeline = timelineFor(work);
  const prepared = await prepareWorkScenes(work, timeline);
  const first = timeline.clips[1]?.startFrame;
  if (first === undefined) throw Error('缺少后镜起始帧');
  const after =
    Math.floor(((120000 + durationTicks - 1) * fps.numerator) / (60000 * fps.denominator)) + 1;
  return Array.from({ length: after - first + 1 }, (_, i) => {
    const frame = evalFrame(prepared, first + i, wide, {}, {}, undefined, {
      offsetTicks: 0,
      exportCenter: true,
    });
    const layer = frame.layers.find((l) => l.clipId === 'b');
    if (!layer) throw Error('缺少后镜');
    expect(layer.transitionId).toBe(first + i < after ? 't' : undefined);
    if (kind === 'push' || kind === 'slide') expect(layer.transitionScale).toBe(1);
    return {
      x: layer.offsetX / wide.widthPx,
      y: layer.offsetY / wide.heightPx,
      scale: layer.transitionScale,
      opacity: layer.opacity,
      wipe: layer.wipe,
      overlay: frame.dipOverlays?.[0]?.opacity ?? 0,
      blur: Math.max(layer.transitionBlur?.x ?? 0, layer.transitionBlur?.y ?? 0),
    };
  });
}

type State = Awaited<ReturnType<typeof transition>>[number];

function checkSteps(states: State[], kind: TransitionSpec['kind']) {
  const intervals = states.length - 2;
  // 位移和擦除在首帧隐藏后镜，闪白和浸黑在遮罩峰值切底图。
  const switches = ['film_flash', 'dip_black', 'dip_white'].includes(kind);
  const hiddenStart = ['push', 'slide', 'whip_pan', 'wipe'].includes(kind);
  const end = { x: 0, y: 0, scale: 1, opacity: 1, wipe: 1, overlay: 0, blur: 0 };
  expect(states.slice(-2)).toEqual([end, end]);
  for (const [i, current] of states.slice(1, -1).entries()) {
    const prev = states[i];
    if (!prev) throw Error('缺少前一帧');
    const last = i + 1 === intervals;
    // 峰速小于平均速度的四倍，末段速度趋零，最后一步随帧间隔平方缩小。
    const bound = last && intervals >= 4 ? 0.35 / intervals ** 2 : 4 / intervals;
    expect(current.x).toBeGreaterThanOrEqual(0);
    const deltas = [prev.x - current.x, prev.y - current.y, current.wipe - prev.wipe];
    expect(Math.min(...deltas)).toBeGreaterThanOrEqual(0);
    expect(current.opacity).toBeGreaterThanOrEqual(prev.opacity);
    if (last || (!switches && !(hiddenStart && i === 0)))
      deltas.push(current.opacity - prev.opacity);
    // 闪光切底时后镜从不可见直接进入峰值缩放。
    if (kind !== 'film_flash' || prev.opacity > 0)
      deltas.push(Math.abs(current.scale - prev.scale));
    expect(Math.max(...deltas, Math.abs(current.overlay - prev.overlay) / 3)).toBeLessThanOrEqual(
      bound,
    );
  }
}

it.each([
  'push',
  'slide',
  'whip_pan',
  'zoom_through',
  'fade',
  'wipe',
  'semantic_morph',
  'zoom_dissolve',
  'blur_dissolve',
  'light_leak',
  'film_flash',
  'dip_white',
  'dip_black',
] as const)('%s 弹簧无过冲且减速落定，末帧与窗口外首帧一致', async (kind) => {
  for (const fps of rates) {
    for (const duration of [
      Math.ceil((60000 * fps.denominator) / fps.numerator),
      8000,
      24000,
      33751,
      60000,
      120000,
    ]) {
      checkSteps(await transition(kind, duration, fps), kind);
    }
  }
});

it('推移按首末可见帧间距缩放，起步后快速推进且末段持续减速', async () => {
  const fps = { numerator: 30, denominator: 1 };
  const short = await transition('push', 24000, fps);
  const long = await transition('push', 112000, fps);
  expect(short[0]?.x).toBe(1);
  expect(short[3]?.x).toBeLessThan(0.4);
  for (const [i, state] of short.slice(0, -1).entries()) {
    expect(state.x).toBe(long[i * 5]?.x);
  }
  expect(short.at(-3)?.x).toBeLessThan(1.1 / wide.widthPx);
});
