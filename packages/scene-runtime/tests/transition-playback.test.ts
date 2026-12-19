import { expect, it } from 'vitest';
import type { TransitionSpec } from '@linetest/contracts';
import { composeFrame, evalFrame, prepareWorkScenes } from '../src/index.js';
import { clip, timelineFor, track, wide, workFor } from './fixtures.js';

function shot(id: string, startTick: number, endTick: number) {
  return clip(
    id,
    { kind: 'custom_scene', runtime: 'canvas2d', path: 'scenes/c.ts', props: {} },
    startTick,
    endTick,
  );
}

function transition(kind: TransitionSpec['kind'], durationTicks = 24000): TransitionSpec {
  return { id: 'ab', fromClipId: 'a', toClipId: 'b', kind, durationTicks };
}

it.each([
  'fade',
  'push',
  'slide',
  'wipe',
  'whip_pan',
  'zoom_dissolve',
  'zoom_through',
  'blur_dissolve',
  'light_leak',
  'film_flash',
  'dip_black',
  'dip_white',
  'semantic_morph',
] as const)('%s 顺接只冻结前镜，后镜在切点、中点和末帧按原时钟播放', async (kind) => {
  const work = workFor(track('main', shot('a', 20000, 60000), shot('b', 60000, 120000)));
  work.transitions = [transition(kind)];
  const timeline = timelineFor(work);
  const prepared = await prepareWorkScenes(work, timeline);
  const plain = await prepareWorkScenes({ ...work, transitions: [] }, timeline);
  const at = (frameIndex: number) => composeFrame({ prepared, frameIndex, viewport: wide });
  const original = (frame: number) => evalFrame(plain, frame, wide);
  expect(at(29).frame).toStrictEqual(original(29));
  const last = original(29).layers[0]?.surface;
  expect(last).toMatchObject({ frameIndex: 29, localFrame: 19, totalFrames: 20, progress: 1 });
  const middle = at(36);
  for (const i of [0, 6, 11]) {
    const { frame } = at(30 + i);
    expect(frame.layers.map((layer) => layer.clipId)).toEqual(['a', 'b']);
    const [a, b] = frame.layers;
    expect(a?.surface).toStrictEqual(last);
    expect(b?.surface).toStrictEqual(original(30 + i).layers[0]?.surface);
    expect(b?.surface).toMatchObject({ localFrame: i, timeSec: i / 30, totalFrames: 30 });
    if (i === 0) {
      expect(a).toMatchObject({ opacity: 1, offsetY: 0, transitionScale: 1, wipe: 1 });
      expect(Math.abs(a?.offsetX ?? Infinity)).toBe(0);
      expect(b?.opacity).toBe(0);
      expect(frame.dipOverlays?.[0]?.opacity ?? 0).toBe(0);
    }
  }
  expect(at(42).frame).toStrictEqual(original(42));
  expect(at(36)).toStrictEqual(middle);
});

it('语义变形以定格末帧和后镜当前帧的元素位置配对', async () => {
  const path = 'scenes/moving.ts';
  const moving = (id: string, start: number, x: number) =>
    clip(id, { kind: 'custom_scene', runtime: 'svg', path, props: { x } }, start, start + 60000);
  const work = workFor(track('main', moving('a', 0, 0), moving('b', 60000, 100)));
  work.transitions = [transition('semantic_morph')];
  const prepared = await prepareWorkScenes(work, timelineFor(work));
  const sources = {
    [path]: `export function renderFrame(ctx) {
      const x = ctx.props.x + ctx.localFrame;
      return { svg: '<rect x="' + x + '" width="20" height="20"/>',
        elements: [{ id: 'moving', box: { x, y: 0, width: 20, height: 20 } }] };
    }`,
  };
  const at = (i: number) =>
    evalFrame(prepared, i, wide, {}, sources).layers.map(
      (layer) => layer.elements.find((e) => e.id === 'moving')?.box.x,
    );
  expect(at(30)).toEqual([29, 29]);
  expect(at(36)).toEqual([67.5, 67.5]);
  expect(at(42)).toEqual([112]);
  expect(at(36)).toEqual([67.5, 67.5]);
});

it('非整帧切点按绝对刻度判定窗口，后镜从实际可见首帧计数', async () => {
  const work = workFor(track('main', shot('a', 0, 60001), shot('b', 60001, 120000)));
  work.fps = { numerator: 24000, denominator: 1001 };
  work.transitions = [transition('fade', 10000)];
  const prepared = await prepareWorkScenes(work, timelineFor(work));
  const at = (frame: number) => evalFrame(prepared, frame, wide).layers;
  expect(at(23).map((l) => l.clipId)).toEqual(['a']);
  expect(at(24).map((l) => l.surface?.localFrame)).toEqual([23, 0]);
  expect(at(27).map((l) => l.surface?.localFrame)).toEqual([23, 3]);
  expect(at(28)).toMatchObject([{ clipId: 'b', surface: { localFrame: 4 } }]);
});

it('视频定格在源出点前，后镜从入点按素材帧率继续播放', async () => {
  const video = (id: string, start: number, source: number) =>
    clip(
      id,
      {
        kind: 'media',
        stream: 'visual',
        assetId: 'video',
        sourceRange: { startTick: source, endTick: source + 60000 },
      },
      start,
      start + 60000,
    );
  const work = workFor(track('main', video('a', 0, 60000), video('b', 60000, 180000)));
  work.transitions = [transition('push')];
  const prepared = await prepareWorkScenes(work, timelineFor(work), {
    mediaSources: {
      video: { widthPx: 1920, heightPx: 1080, fps: { numerator: 60, denominator: 1 } },
    },
  });
  for (const i of [0, 6, 11]) {
    expect(evalFrame(prepared, 30 + i, wide).layers.map((l) => l.media)).toMatchObject([
      { sourceTick: 119999, sourceFrame: 119 },
      { sourceTick: 180000 + i * 2000, sourceFrame: 180 + i * 2 },
    ]);
  }
});

it('短后镜末帧完整可见，末帧之后不再借用前镜', async () => {
  const work = workFor(track('main', shot('a', 0, 60000), shot('b', 60000, 68000)));
  work.transitions = [transition('fade')];
  const prepared = await prepareWorkScenes(work, timelineFor(work));
  expect(evalFrame(prepared, 32, wide).layers[1]?.opacity).toBeCloseTo(23 / 27);
  expect(evalFrame(prepared, 33, wide).layers).toMatchObject([
    { clipId: 'b', opacity: 1, surface: { localFrame: 3 } },
  ]);
  expect(evalFrame(prepared, 34, wide).layers).toEqual([]);
});

it('连续顺接时短中段只在后一窗口定格，前一窗口不会多活一帧', async () => {
  const work = workFor(
    track('main', shot('a', 0, 60000), shot('b', 60000, 68000), shot('c', 68000, 128000)),
  );
  work.transitions = [
    transition('fade'),
    { ...transition('fade'), id: 'bc', fromClipId: 'b', toClipId: 'c' },
  ];
  const prepared = await prepareWorkScenes(work, timelineFor(work));
  const at = (frame: number) => evalFrame(prepared, frame, wide).layers;
  expect(at(32).map((l) => l.clipId)).toEqual(['a', 'b']);
  expect(at(33).map((l) => l.clipId)).toEqual(['b']);
  expect(at(34)).toMatchObject([
    { clipId: 'b', opacity: 1, surface: { localFrame: 3 } },
    { clipId: 'c', opacity: 0, surface: { localFrame: 0 } },
  ]);
  expect(at(36).map((l) => l.opacity)).toEqual([0.5, 0.5]);
  expect(at(38)).toMatchObject([{ clipId: 'c', surface: { localFrame: 4 } }]);
});

it('真实重叠仍同时播放两镜，交集结束即只剩后镜', async () => {
  const work = workFor(track('main', shot('a', 0, 68000), shot('b', 60000, 120000)));
  work.transitions = [transition('fade')];
  const prepared = await prepareWorkScenes(work, timelineFor(work));
  expect(evalFrame(prepared, 32, wide).layers).toMatchObject([
    { opacity: 0.5, surface: { localFrame: 32 } },
    { opacity: 0.5, surface: { localFrame: 2 } },
  ]);
  expect(evalFrame(prepared, 34, wide).layers).toMatchObject([
    { clipId: 'b', surface: { localFrame: 4 } },
  ]);
});

it.each([transition('cut'), transition('fade', 0)])(
  '$kind 硬切及零时长不借用相邻画面',
  async (spec) => {
    const work = workFor(track('main', shot('a', 0, 60000), shot('b', 60000, 120000)));
    work.transitions = [spec];
    const prepared = await prepareWorkScenes(work, timelineFor(work));
    expect(evalFrame(prepared, 29, wide).layers).toMatchObject([
      { clipId: 'a', surface: { localFrame: 29 } },
    ]);
    expect(evalFrame(prepared, 30, wide).layers).toMatchObject([
      { clipId: 'b', surface: { localFrame: 0 } },
    ]);
  },
);

it.each([
  { reverse: false, startTick: 1, sourceTick: 60000, sourceFrame: 30 },
  { reverse: true, startTick: 1999, sourceTick: 1999, sourceFrame: 0 },
])(
  '两倍速出点直接取源区间端点，倒放=$reverse',
  async ({ reverse, startTick, sourceTick, sourceFrame }) => {
    const a = clip(
      'a',
      {
        kind: 'media',
        stream: 'visual',
        assetId: 'video',
        sourceRange: { startTick, endTick: startTick + 60000 },
        playback: { mode: 'play', speed: 2, loop: false, reverse },
      },
      0,
      30000,
    );
    const work = workFor(track('main', a, shot('b', 30000, 90000)));
    work.transitions = [transition('fade')];
    const prepared = await prepareWorkScenes(work, timelineFor(work));
    for (const index of [21, 15, 26, 21]) {
      expect(evalFrame(prepared, index, wide).layers[0]?.media).toMatchObject({
        sourceTick,
        sourceFrame,
      });
    }
  },
);

it('顺接后紧跟重叠转场时，乱序求值和交换转场顺序都不会复活已退场的镜头', async () => {
  const c = shot('c', 68000, 130000);
  c.transform = {
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    rotationDegrees: 0,
    opacity: 0.6,
    blendMode: 'normal',
    fit: 'contain',
  };
  const work = workFor(track('main', shot('a', 0, 60000), shot('b', 60000, 84000), c));
  work.transitions = [
    transition('push'),
    { ...transition('push', 8000), id: 'bc', fromClipId: 'b', toClipId: 'c' },
  ];
  const timeline = timelineFor(work);
  const ordered = await prepareWorkScenes(work, timeline);
  const reversed = await prepareWorkScenes(
    { ...work, transitions: [...work.transitions].reverse() },
    timeline,
  );
  const view = { ...wide, widthPx: 320, heightPx: 180 };
  for (const index of [36, 38, 41, 34, 37, 36, 38]) {
    const frame = evalFrame(ordered, index, view);
    expect.soft(evalFrame(reversed, index, view)).toStrictEqual(frame);
    if (index === 36) expect(frame.layers[1]).toMatchObject({ clipId: 'b', offsetX: -160 });
    if (index >= 38) expect.soft(frame.layers).toMatchObject([{ clipId: 'c', opacity: 0.6 }]);
  }
});

it.each([
  { kind: 'fade', endTick: 62000, last: 30 },
  { kind: 'dip_black', endTick: 64000, last: 31 },
] as const)('$kind 极短末镜至少留一整帧完整画面', async ({ kind, endTick, last }) => {
  const work = workFor(track('main', shot('a', 0, 60000), shot('b', 60000, endTick)));
  work.transitions = [transition(kind)];
  const timeline = timelineFor(work);
  const prepared = await prepareWorkScenes(work, timeline);
  const plain = await prepareWorkScenes({ ...work, transitions: [] }, timeline);
  expect(evalFrame(prepared, last, wide)).toStrictEqual(evalFrame(plain, last, wide));
  if (last === 31)
    expect(evalFrame(prepared, 30, wide).layers.map((l) => l.opacity)).toEqual([1, 0]);
});
