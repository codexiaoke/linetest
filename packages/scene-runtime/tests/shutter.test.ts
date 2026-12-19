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
