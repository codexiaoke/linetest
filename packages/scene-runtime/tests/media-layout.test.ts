import { expect, it } from 'vitest';
import {
  VideoToolSchemas,
  type MediaPayload,
  type Transform,
  type TransitionSpec,
} from '@linetest/contracts';
import {
  evalFrame,
  prepareWorkScenes,
  renderFrameToHtml,
  inspectFrameLayout,
} from '../src/index.js';
import { clip, track, wide, tall, timelineFor, workFor } from './fixtures.js';
const base: Transform = {
  x: 0,
  y: 0,
  width: 1,
  height: 1,
  rotationDegrees: 0,
  opacity: 1,
  blendMode: 'normal',
  fit: 'contain',
};
const source = {
  widthPx: 640,
  heightPx: 480,
  fps: { numerator: 24, denominator: 1 },
  durationTicks: 120000,
};
async function media(playback: MediaPayload['playback'], transform: Transform = base) {
  const c = clip(
    'm',
    {
      kind: 'media',
      assetId: 'video',
      stream: 'visual',
      sourceRange: { startTick: 30000, endTick: 60000 },
      playback,
    },
    0,
    120000,
    {
      transform,
      effects: [
        {
          id: 'cursor',
          kind: 'cursor',
          smoothing: 0.7,
          showClicks: true,
          range: { startTick: 0, endTick: 120000 },
        },
      ],
    },
  );
  const w = workFor(track('overlay', c));
  return prepareWorkScenes(w, timelineFor(w), { mediaSources: { video: source } });
}
const play = { mode: 'play', speed: 1, reverse: false, loop: false } as const;
it.each([
  ['正常', play, 5, 16],
  ['双倍', { ...play, speed: 2 }, 5, 20],
  ['倒放', { ...play, reverse: true }, 0, 23],
  ['倒放中段', { ...play, reverse: true }, 5, 19],
  ['区间结束保持末帧', play, 30, 23],
  ['循环', { ...play, loop: true }, 15, 12],
  ['反向倍速循环', { ...play, speed: 2, loop: true, reverse: true }, 8, 23],
  ['定格', { mode: 'freeze', sourceFrame: 37 }, 50, 37],
] as const)('源帧映射：%s', async (_name, playback, frame, expected) => {
  const prepared = await media(playback);
  expect(evalFrame(prepared, frame, wide).layers[0]?.media?.sourceFrame).toBe(expected);
});

it('contain / cover / 模糊背景、裁切和录屏点击使用同一源坐标', async () => {
  const contain = await media(play);
  const first = evalFrame(contain, 0, wide, { video: [{ tick: 30000, x: 0.25, y: 0.5 }] });
  expect(first.layers[0]?.media?.imageBox).toEqual({ x: 240, y: 0, width: 1440, height: 1080 });
  expect(first.layers[0]?.effects[0]).toMatchObject({
    kind: 'cursor',
    point: { x: 600, y: 540 },
    ripples: [{ progress: 0 }],
  });
  const cover = await media(play, { ...base, fit: 'cover' });
  expect(evalFrame(cover, 0, wide).layers[0]?.media?.imageBox).toEqual({
    x: 0,
    y: -180,
    width: 1920,
    height: 1440,
  });
  const p = await media(play, {
    ...base,
    fit: 'blur_background',
    crop: { x: 0.5, y: 0, width: 0.5, height: 1 },
  });
  const f = evalFrame(p, 0, wide);
  expect(f.layers[0]?.media?.visibleBox).toEqual({ x: 600, y: 0, width: 720, height: 1080 });
  expect(renderFrameToHtml(f)).toContain('素材帧待解码');
  const image = 'data:image/png;base64,AAAA';
  const html = renderFrameToHtml(f, { video: { 12: image } });
  expect(html).toContain('data-source-frame="12"');
  expect(html).toContain('<feGaussianBlur');
  expect(html).toContain(image);
  expect(html).not.toContain('素材帧待解码');
});
it('同轨独立片段重叠、超框和竖屏小字号均给出符合工具契约的问题', async () => {
  const make = (id: string, x: number) =>
    clip(
      id,
      {
        kind: 'primitive_scene',
        objects: [{ kind: 'terminal_box', id: 'text' + id, lines: ['超长文本'.repeat(50)] }],
        actions: [],
      },
      0,
      60000,
      { aspectOverrides: { '9:16': { x, y: 0.8, width: 0.25, height: 0.08 } } },
    );
  const w = workFor(track('overlay', make('a', 0.5), make('b', 0.55)));
  const p = await prepareWorkScenes(w, timelineFor(w)),
    frame = evalFrame(p, 1, tall);
  const issues = inspectFrameLayout(frame);
  expect(new Set(issues.map((i) => i.kind))).toEqual(
    new Set(['text_truncated', 'overlap', 'outside_safe_area', 'font_too_small']),
  );
  expect(issues.find((i) => i.kind === 'overlap')?.elementIds).toEqual(['texta', 'textb']);
  const issueSchema = VideoToolSchemas.inspect_frames.output.shape.frames.element.shape.issues;
  expect(issueSchema.safeParse(issues).success).toBe(true);
});
it('同一画面中分栏、铺满背景和透明元素不误报', async () => {
  const s = clip('scene', {
    kind: 'primitive_scene',
    objects: [
      { kind: 'callout_card', id: 'a', title: 'A', body: 'B' },
      { kind: 'terminal_box', id: 'b', lines: ['ok'] },
    ],
    actions: [],
  });
  const take = s.takes[0];
  if (!take) throw Error('缺少合成候选');
  const w = workFor(
    track('main', s),
    track(
      'overlay',
      clip('hidden', take.payload, 0, 240000, { transform: { ...base, x: 2, opacity: 0 } }),
    ),
  );
  const p = await prepareWorkScenes(w, timelineFor(w));
  expect(inspectFrameLayout(evalFrame(p, 1, wide))).toEqual([]);
});
it.each(['cut', 'fade', 'slide', 'push', 'wipe', 'semantic_morph'] as const)(
  '%s 转场在切点前预显，在半开切点只余下一镜',
  async (kind: TransitionSpec['kind']) => {
    const seg = (id: string, start: number, x: number) =>
      clip(
        id,
        {
          kind: 'primitive_scene',
          objects: [{ kind: 'terminal_box', id: 'shared', lines: [id] }],
          actions: [],
        },
        start,
        start + 60000,
        { transform: { ...base, x, width: 0.5 } },
      );
    const w = workFor(track('main', seg('a', 0, 0), seg('b', 60000, 0.5)));
    w.transitions = [{ id: 't', kind, durationTicks: 24000, fromClipId: 'a', toClipId: 'b' }];
    const p = await prepareWorkScenes(w, timelineFor(w));
    const frame = evalFrame(p, 24, wide),
      [a, b] = frame.layers;
    expect(evalFrame(p, 30, wide).layers.map((l) => l.clipId)).toEqual(['b']);
    if (kind === 'cut') {
      expect(frame.layers.map((l) => l.clipId)).toEqual(['a']);
      return;
    }
    expect(frame.layers.map((l) => l.clipId)).toEqual(['a', 'b']);
    if (!a || !b) throw Error('缺少转场图层');
    switch (kind) {
      case 'fade':
        expect([a.opacity, b.opacity]).toEqual([0.5, 0.5]);
        break;
      case 'slide':
        expect([a.offsetX, b.offsetX]).toEqual([0, 960]);
        break;
      case 'push':
        expect([a.offsetX, b.offsetX]).toEqual([-960, 960]);
        break;
      case 'wipe':
        expect(b.wipe).toBe(0.5);
        expect(renderFrameToHtml(frame)).toContain('clipPath');
        break;
      case 'semantic_morph':
        expect(a.elements[0]?.box.x).toBe(528);
        expect(b.elements[0]?.box).toEqual(a.elements[0]?.box);
        break;
    }
  },
);

it('静态图片复用源帧零，可只提供图片尺寸', async () => {
  const w = workFor(
    track('overlay', clip('photo', { kind: 'media', assetId: 'video', stream: 'visual' })),
  );
  const asset = w.assets[0];
  if (!asset) throw Error('无测试素材');
  asset.kind = 'image';
  const p = await prepareWorkScenes(w, timelineFor(w), {
    mediaSources: { video: { widthPx: 100, heightPx: 100 } },
  });
  const m = evalFrame(p, 75, wide).layers[0]?.media;
  expect(m?.sourceFrame).toBe(0);
  expect(m?.imageBox).toEqual({ x: 420, y: 0, width: 1080, height: 1080 });
});
