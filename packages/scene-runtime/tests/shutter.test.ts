import { expect, it } from 'vitest';
import { composeFrame, prepareWorkScenes } from '../src/index.js';
import { clip, track, workFor, timelineFor, wide } from './fixtures.js';

it.each(['canvas2d', 'three'] as const)(
  '%s 快门时刻连续，整数帧号和转场中心保持稳定',
  async (runtime) => {
    const shot = (id: string, start: number) =>
      clip(
        id,
        { kind: 'custom_scene', runtime, path: 'scenes/a.ts', props: {} },
        start,
        start + 60000,
      );
    const work = workFor(track('main', shot('a', 0), shot('b', 60000)));
    work.transitions = [
      { id: 'push', kind: 'push', fromClipId: 'a', toClipId: 'b', durationTicks: 24000 },
    ];
    const prepared = await prepareWorkScenes(work, timelineFor(work));
    const at = (offsetTicks: number) =>
      composeFrame({ prepared, viewport: wide, frameIndex: 36, sample: { offsetTicks } }).frame;
    const mid = at(400);
    expect(mid.tick).toBe(72400);
    const layer = mid.layers[1];
    expect(layer?.surface).toMatchObject({ frameIndex: 36, localFrame: 6 });
    expect(layer?.surface?.timeSec).toBeCloseTo(6.2 / 30);
    expect(layer?.surface?.progress).toBeCloseTo(6.2 / 29);
    expect(at(-400).layers[1]?.offsetX).not.toBe(layer?.offsetX);
    expect(at(400)).toEqual(mid);
    expect(() => at(0.5)).toThrow(RangeError);
  },
);

it('快门底图去除字幕和复刻光标，整帧仍带两者', async () => {
  const work = workFor(
    track(
      'main',
      clip('ui', { kind: 'custom_scene', runtime: 'html', path: 'scenes/ui.ts', props: {} }),
    ),
    track('voice', clip('voice', { kind: 'narration', text: '中心字幕', words: [] })),
  );
  const prepared = await prepareWorkScenes(work, timelineFor(work));
  const customScenes = {
    'scenes/ui.ts': `export function pointerPath(){return [{at:0,x:0.5,y:0.5}]}
 export function renderFrame(ctx){return '<div>'+ctx.timeSec+'</div>'}`,
  };
  const input = { prepared, customScenes, viewport: wide, frameIndex: 15 };
  const center = composeFrame(input);
  expect(center.html).toContain('data-lt-pointer');
  expect(composeFrame({ ...input, sample: { offsetTicks: 0, exportCenter: true } })).toEqual(
    center,
  );
  expect(center.frame.layers.map((l) => l.trackKind)).toContain('voice');
  const clean = composeFrame({ ...input, sample: { offsetTicks: 300 } });
  expect(clean.html).not.toContain('data-lt-pointer');
  expect(clean.frame.layers.map((l) => l.trackKind)).toEqual(['main']);
  expect(clean.html).toContain('0.505');
});

it('转场中延续的前镜同样带快门偏移，进度停在 1', async () => {
  const shot = (id: string, start: number) =>
    clip(
      id,
      { kind: 'custom_scene', runtime: 'canvas2d', path: 'scenes/a.ts', props: {} },
      start,
      start + 60000,
    );
  const work = workFor(track('main', shot('a', 0), shot('b', 60000)));
  work.transitions = [
    { id: 'push', kind: 'push', fromClipId: 'a', toClipId: 'b', durationTicks: 24000 },
  ];
  const prepared = await prepareWorkScenes(work, timelineFor(work));
  const at = (offsetTicks: number) =>
    composeFrame({ prepared, viewport: wide, frameIndex: 36, sample: { offsetTicks } }).frame;
  const before = at(0).layers.find((l) => l.clipId === 'a')?.surface;
  const shifted = at(400).layers.find((l) => l.clipId === 'a')?.surface;
  expect(before).toMatchObject({ localFrame: 36, progress: 1 });
  expect(before?.timeSec).toBeCloseTo(36 / 30);
  expect(shifted?.timeSec).toBeCloseTo(36.2 / 30);
  expect(shifted?.progress).toBe(1);
});

it.each(['push', 'slide'] as const)('%s 仅沿运动轴滤波，边缘覆盖接近密集时间采样', async (kind) => {
  const shot = (id: string, start: number) =>
    clip(id, { kind: 'primitive_scene', objects: [], actions: [] }, start, start + 120000);
  const work = workFor(track('main', shot('a', 0), shot('b', 120000)));
  work.transitions = [{ id: 't', kind, fromClipId: 'a', toClipId: 'b', durationTicks: 120000 }];
  const prepared = await prepareWorkScenes(work, timelineFor(work));
  const input = { prepared, viewport: { ...wide, widthPx: 320, heightPx: 180 }, frameIndex: 90 };
  const sharp = composeFrame(input);
  const exported = composeFrame({ ...input, sample: { offsetTicks: 0, exportCenter: true } });
  expect(sharp.frame.layers[1]?.transitionBlur).toBeUndefined();
  expect(exported.frame.transitionExposed).toBe(true);
  const blur = exported.frame.layers[1]?.transitionBlur;
  expect(blur?.y).toBe(0);
  expect(exported.frame.layers[0]?.transitionBlur).toEqual(kind === 'push' ? blur : undefined);
  const sigma = blur?.x ?? 0;
  expect(sigma).toBeGreaterThan(1);
  expect(exported.html).toContain('stdDeviation="' + sigma + ' 0"');
  // 以垂直黑白边界为例，对照实际缓动下 101 个时刻的覆盖率，检查整条剖面。
  const edge = sharp.frame.layers[1]?.offsetX ?? 0;
  const positions = Array.from({ length: 101 }, (_, i) => {
    const frame = composeFrame({ ...input, sample: { offsetTicks: (i - 50) * 10 } }).frame;
    return (frame.layers[1]?.offsetX ?? 0) - edge;
  });
  const weights = Array.from({ length: 201 }, (_, i) =>
    Math.exp(-0.5 * ((i - 100) / 10 / sigma) ** 2),
  );
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  for (let x = -8; x <= 8; x++) {
    const reference = positions.filter((p) => p <= x).length / positions.length;
    expect(Math.abs(sum(weights.slice(0, 101 + x * 10)) / sum(weights) - reference)).toBeLessThan(
      0.08,
    );
  }
  const fast = composeFrame({
    ...input,
    viewport: wide,
    sample: { offsetTicks: 0, exportCenter: true },
  });
  expect(fast.frame.layers[1]?.transitionBlur).toEqual({ x: 3, y: 0 });
});
