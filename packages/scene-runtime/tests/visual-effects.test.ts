import { expect, it } from 'vitest';
import type { EffectSpec, TransitionSpec } from '@linetest/contracts';
import { evalFrame, prepareWorkScenes, renderFrameToHtml, sampleEase } from '../src/index.js';
import { clip, wide, timelineFor, workFor, track } from './fixtures.js';

const region = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
const range = { startTick: 0, endTick: 200000 };

async function sampleWork(work: ReturnType<typeof workFor>) {
  const prepared = await prepareWorkScenes(work, timelineFor(work));
  return (index: number) => evalFrame(prepared, index, wide);
}
function effectsWork(effects: EffectSpec[]) {
  return workFor(
    track(
      'main',
      clip('scene', { kind: 'primitive_scene', objects: [], actions: [] }, 0, 240000, { effects }),
    ),
  );
}
it.each([true, false])('深色状态 %s 下五种底板的可见图元不同且乱序复算一致', async (dark) => {
  const work = effectsWork([]);
  work.visualTheme.background = dark ? '#101215' : '#fafaf7';
  work.visualTheme.foreground = dark ? '#ffffff' : '#18181b';
  const base = await sampleWork(work);
  const normalized = (svg: string) =>
    svg.replaceAll(/lt[a-z0-9]+l(?=(?:glow|dots|grid|blueprint|paper|arrow|\d))/g, 'id');
  const fallback = normalized(renderFrameToHtml(base(0)));
  const textures = new Set<string>();
  for (const pattern of ['dots', 'grid', 'paper', 'blueprint', 'clean'] as const) {
    work.visualTheme.surfacePattern = pattern;
    const frame = await sampleWork(work);
    const svg = renderFrameToHtml(frame(0));
    frame(17);
    expect(renderFrameToHtml(frame(0))).toBe(svg);
    expect(svg).not.toContain('--ui-');
    expect(svg).toContain(
      'stop-opacity="' + (dark ? 0.12 : 0.075) * (pattern === 'clean' ? 0.35 : 1) + '"',
    );
    if (pattern === 'dots') expect(normalized(svg)).toBe(fallback);
    const tile = svg.match(/<pattern[^>]*>(.*?)<\/pattern>/)?.[1] ?? '';
    expect(tile.length > 0).toBe(pattern !== 'clean');
    textures.add(tile);
    if (pattern !== 'clean') expect(svg.match(new RegExp(pattern + '\\)"', 'g'))).toHaveLength(2);
    if (pattern === 'blueprint') expect(svg.match(/opacity="0.42"/g)).toHaveLength(2);
  }
  expect(textures.size).toBe(5);
});

it.each([undefined, 0] as const)('运镜与聚焦共用包络，回拉占比 %s', async (exitFraction) => {
  const settings = { range, region, exitFraction };
  const frame = await sampleWork(
    effectsWork([
      { id: 'zoom', kind: 'zoom', scale: 2, ...settings },
      { id: 'focus', kind: 'focus', dim: 0.8, ...settings },
    ]),
  );
  for (const [index, expected] of [
    [0, 0],
    [11, 0.5],
    [22, 1],
    [50, 1],
    [78, 1],
    [89, exitFraction === 0 ? 1 : 0.5],
    [99, exitFraction === 0 ? 1 : sampleEase('smooth', 1 / 22)],
  ] as const) {
    const effects = frame(index).layers[0]?.effects;
    const zoom = effects?.find((e) => e.kind === 'zoom');
    const focus = effects?.find((e) => e.kind === 'focus');
    expect(zoom?.scale).toBeCloseTo(1 + expected, 10);
    expect(focus?.dim).toBeCloseTo(0.8 * expected, 10);
  }
  expect(frame(100).layers[0]?.effects).toEqual([]);
});
it('入场、回拉分别按配置的占比与线性缓动采样', async () => {
  const frame = await sampleWork(
    effectsWork([
      {
        id: 'z',
        kind: 'zoom',
        range,
        region,
        scale: 3,
        enterFraction: 0.4,
        exitFraction: 0.2,
        easing: 'linear',
      },
    ]),
  );
  for (const [index, scale] of [
    [10, 1.5],
    [50, 3],
    [95, 1.5],
  ] as const)
    expect(frame(index).layers[0]?.effects[0]).toMatchObject({ scale: expect.closeTo(scale, 10) });
});
it.each(['circle', 'underline', 'leader', 'highlighter', 'brace', 'stamp'] as const)(
  '%s 支持作品覆盖色、进场后保持完整并可乱序重复抽帧',
  async (shape) => {
    const frame = await sampleWork(
      effectsWork([
        { kind: 'annotation', id: 'a', range, region, shape, label: 'a<&', color: '#099977' },
      ]),
    );
    const start = renderFrameToHtml(frame(0));
    // 200,000 ticks（100 帧）的标注前 0.6s（18 帧）完成进场绘制，第 9 帧为 50%，第 50 帧已完整保持。
    const mid = renderFrameToHtml(frame(9));
    const held = renderFrameToHtml(frame(50));
    expect(frame(9).layers[0]?.effects[0]).toMatchObject({
      shape,
      progress: 0.5,
      label: 'a<&',
      color: '#099977',
    });
    expect(frame(50).layers[0]?.effects[0]).toMatchObject({
      shape,
      progress: 1,
      label: 'a<&',
      color: '#099977',
    });
    expect(mid).toContain('#099977');
    expect(held).toContain('#099977');
    if (shape === 'highlighter') {
      expect(mid).toMatch(/width="480"[^>]+fill="#099977" opacity="0.36"/);
      expect(held).toMatch(/width="960"[^>]+fill="#099977" opacity="0.36"/);
      expect(start).toMatch(/width="0"[^>]+fill="#099977"/);
    } else if (shape === 'stamp') {
      expect(held).toContain('rotate(-8) scale(');
      expect(start).toContain('scale(0.64)" opacity="0"');
      expect(held.match(/stroke="#099977"/g)).toHaveLength(2);
      expect(held).toContain('>A&lt;&amp;</text>');
    } else {
      expect(held).toContain('stroke-dashoffset="0"');
      if (shape !== 'leader') expect(mid).toContain('stroke-dashoffset="0.5"');
      if (shape === 'brace') expect(held).toMatch(/<path d="M[^"]+Q[^"]+Q/);
      if (shape === 'brace' || shape === 'leader') expect(held).toContain('>a&lt;&amp;</text>');
    }
    frame(98);
    expect(renderFrameToHtml(frame(50))).toBe(held);
  },
);
it('印章缺省使用朱红色和重点字样', async () => {
  const frame = await sampleWork(
    effectsWork([{ kind: 'annotation', shape: 'stamp', id: 's', range, region }]),
  );
  expect(renderFrameToHtml(frame(50))).toContain('fill="#dc2626">重点</text>');
});

async function transition(kind: TransitionSpec['kind'], direction?: TransitionSpec['direction']) {
  const shot = (id: string, start: number, end: number) =>
    clip(id, { kind: 'primitive_scene', objects: [], actions: [] }, start, end);
  const work = workFor(track('main', shot('a', 0, 120000), shot('b', 120000, 300000)));
  work.transitions = [
    { kind, direction, id: 't', fromClipId: 'a', toClipId: 'b', durationTicks: 120000 },
  ];
  // 转场从第 60 帧开始，后镜需多留一秒以检查窗口结束时的正常画面。
  const sample = await sampleWork(work);
  return (offset: number) => sample(60 + offset);
}
it.each(['left', 'right', 'up', 'down'] as const)(
  '推进、滑入与擦除的 %s 方向从切点到转场结束一致',
  async (direction) => {
    const dx = direction === 'left' ? -1920 : direction === 'right' ? 1920 : 0;
    const dy = direction === 'up' ? -1080 : direction === 'down' ? 1080 : 0;
    for (const kind of ['push', 'slide', 'wipe'] as const) {
      const sample = await transition(kind, direction);
      for (const i of [0, 30, 59]) {
        const frame = sample(i);
        const [a, b] = frame.layers;
        const p = sampleEase('smooth', i / 60);
        if (!a || !b) throw Error('缺少转场图层');
        const svg = renderFrameToHtml(frame);
        if (kind === 'wipe') {
          const box = {
            x: direction === 'left' ? 1920 * (1 - p) : 0,
            y: direction === 'up' ? 1080 * (1 - p) : 0,
            width: dx ? 1920 * p : 1920,
            height: dy ? 1080 * p : 1080,
          };
          expect(b.wipeRect).toEqual(box);
          expect(svg).toContain(
            `wipe"><rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}"`,
          );
        } else {
          expect(a.offsetX).toBeCloseTo(kind === 'push' ? dx * p : 0);
          expect(a.offsetY).toBeCloseTo(kind === 'push' ? dy * p : 0);
          expect(b.offsetX).toBeCloseTo(dx * (p - 1));
          expect(b.offsetY).toBeCloseTo(dy * (p - 1));
          expect(svg).toContain(`translate(${b.offsetX} ${b.offsetY})`);
        }
      }
      expect(sample(60).layers).toMatchObject([{ clipId: 'b', offsetX: 0, offsetY: 0, wipe: 1 }]);
    }
  },
);
it.each(['zoom_dissolve', 'dip_black', 'dip_white'] as const)(
  '%s 的首、中、尾帧与转场结束后的合成',
  async (kind) => {
    const sample = await transition(kind);
    for (const i of [0, 15, 30, 45, 59]) {
      const frame = sample(i);
      const [a, b] = frame.layers;
      const p = sampleEase('smooth', i / 60);
      const svg = renderFrameToHtml(frame);
      if (kind === 'zoom_dissolve') {
        expect(a?.transitionScale).toBeCloseTo(1 + 0.08 * p);
        expect(b?.transitionScale).toBeCloseTo(1.06 - 0.06 * p);
        expect([a?.opacity, b?.opacity]).toEqual([1 - p, p]);
        expect(svg).toContain(`matrix(${b?.transitionScale} 0 0 ${b?.transitionScale} `);
      } else {
        const color = kind === 'dip_white' ? '#ffffff' : '#000000';
        const opacity = 1 - Math.abs(2 * p - 1);
        expect([a?.opacity, b?.opacity]).toEqual(p < 0.5 ? [1, 0] : [0, 1]);
        expect(frame.dipOverlays).toEqual([{ color, opacity }]);
        expect(
          svg.endsWith(
            `<rect x="0" y="0" width="1920" height="1080" fill="${color}" opacity="${opacity}"/></svg>`,
          ),
        ).toBe(true);
      }
    }
    expect(sample(60).layers).toMatchObject([{ clipId: 'b', transitionScale: 1, opacity: 1 }]);
    expect(sample(60).dipOverlays).toBeUndefined();
  },
);

it('同帧启动的白色遮罩保留此前正在过黑的全屏遮罩', async () => {
  const shot = (id: string, start: number) =>
    clip(id, { kind: 'primitive_scene', objects: [], actions: [] }, start, start + 120000);
  const work = workFor(
    track('main', shot('a', 0), {
      ...shot('b', 120000),
      range: { startTick: 120000, endTick: 242000 },
    }),
    track('overlay', shot('c', 60000), shot('d', 180000)),
  );
  work.transitions = [
    { kind: 'dip_black', id: 'black', fromClipId: 'a', toClipId: 'b', durationTicks: 120000 },
    { kind: 'dip_white', id: 'white', fromClipId: 'c', toClipId: 'd', durationTicks: 120000 },
  ];
  const frame = (await sampleWork(work))(90);
  expect(frame.dipOverlays).toEqual([
    { color: '#000000', opacity: 1 },
    { color: '#ffffff', opacity: 0 },
  ]);
  expect(renderFrameToHtml(frame)).toMatch(
    /fill="#000000" opacity="1"\/><rect [^>]*fill="#ffffff" opacity="0"\/><\/svg>$/,
  );
});

it.each([undefined, 'left', 'right', 'up', 'down'] as const)(
  '甩镜方向 %s 使用画布轴向模糊，中段冲刺后恢复清晰',
  async (direction) => {
    const sample = await transition('whip_pan', direction);
    const horizontal = direction !== 'up' && direction !== 'down';
    const axis = horizontal ? 'offsetX' : 'offsetY';
    const distance =
      (horizontal ? wide.widthPx : wide.heightPx) *
      (direction === 'right' || direction === 'down' ? 1 : -1);
    const middle = renderFrameToHtml(sample(30));
    for (const [i, travel, radius] of [
      [45, 31 / 32, 15],
      [0, 0, 0],
      [30, 0.5, 30],
      [15, 1 / 32, 15],
    ] as const) {
      const frame = sample(i);
      const [a, b] = frame.layers;
      expect(a?.[axis]).toBeCloseTo(travel * distance);
      expect(b?.[axis]).toBeCloseTo((travel - 1) * distance);
      const blur = horizontal ? { x: radius, y: 0 } : { x: 0, y: radius };
      for (const layer of frame.layers) {
        expect(layer.transitionBlur).toEqual(blur);
        expect(layer.transitionScale).toBeCloseTo(1 + 0.03 * Math.sin((Math.PI * i) / 60) ** 2);
      }
      const svg = renderFrameToHtml(frame);
      if (radius) expect(svg.split(`stdDeviation="${blur.x} ${blur.y}"`)).toHaveLength(3);
      else expect(svg).not.toContain('feGaussianBlur');
    }
    expect(sample(60).layers[0]?.transitionBlur).toBeUndefined();
    expect(renderFrameToHtml(sample(30))).toBe(middle);
  },
);

it('虚化溶解逐帧交换焦点与不透明度，来镜轻微回缩', async () => {
  const sample = await transition('blur_dissolve');
  const middle = renderFrameToHtml(sample(30));
  for (const i of [0, 59, 15, 30]) {
    const p = i / 60;
    const [a, b] = sample(i).layers;
    expect([a?.opacity, b?.opacity]).toEqual([1 - p, p]);
    expect(b?.transitionScale).toBeCloseTo(1.03 - 0.03 * p);
    for (const [layer, ratio] of [
      [a, p],
      [b, 1 - p],
    ] as const) {
      expect(layer?.transitionBlur?.x).toBeCloseTo(19.44 * ratio);
      expect(layer?.transitionBlur?.y).toBeCloseTo(19.44 * ratio);
    }
  }
  expect(middle.match(/<g filter="url\(#[^"]+tb\)">/g)).toHaveLength(2);
  expect(renderFrameToHtml(sample(60))).not.toContain('feGaussianBlur');
  expect(renderFrameToHtml(sample(30))).toBe(middle);
});

it('胶片漏光按时长移动两层暖色光晕，并同步交叉溶解', async () => {
  const sample = await transition('light_leak');
  const middle = renderFrameToHtml(sample(30));
  for (const i of [30, 59, 0, 15]) {
    const p = i / 60;
    const frame = sample(i);
    expect(frame.layers.map((l) => l.opacity)).toEqual([1 - p, p]);
    expect(frame.dipOverlays).toEqual([
      { kind: 'light_leak', progress: p, color: '#ff9642', opacity: 0.88 * Math.sin(Math.PI * p) },
    ]);
    const svg = renderFrameToHtml(frame);
    expect(svg).toContain('style="mix-blend-mode:screen" pointer-events="none"');
    expect(svg).toMatch(/<radialGradient id="[^"]+overlay0rim"/);
    expect(svg).toContain(`cx="${-0.18 + 1.18 * p}"`);
    expect(svg).toContain('#ff9642');
  }
  expect(sample(60).dipOverlays).toBeUndefined();
  expect(renderFrameToHtml(sample(30))).toBe(middle);
});

it('快门闪光在时长 35% 处换镜，暖白高光与镜头缩放同步回落', async () => {
  const sample = await transition('film_flash');
  const peak = renderFrameToHtml(sample(21));
  for (const i of [0, 21, 59, 20, 40]) {
    const p = i / 60;
    const pulse = i < 21 ? p / 0.35 : (1 - p) / 0.65;
    const frame = sample(i);
    expect(frame.layers.map((l) => l.opacity)).toEqual(i < 21 ? [1, 0] : [0, 1]);
    expect(frame.layers[i < 21 ? 0 : 1]?.transitionScale).toBeCloseTo(1 + 0.04 * pulse);
    expect(frame.dipOverlays).toEqual([
      { kind: 'film_flash', color: '#fff7e8', opacity: expect.closeTo(0.92 * pulse), progress: p },
    ]);
  }
  expect(peak).toMatch(/<radialGradient id="[^"]+overlay0"[^>]*><stop stop-color="#fff7e8"/);
  expect(peak).toContain('opacity="0.92" style="mix-blend-mode:screen" pointer-events="none"');
  expect(sample(60).dipOverlays).toBeUndefined();
  expect(renderFrameToHtml(sample(21))).toBe(peak);
});

it('穿屏推进支持同向推进与拉远穿出，中段带柔焦并在首尾帧精准归位', async () => {
  const forward = await transition('zoom_through');
  const mid = forward(30);
  expect(mid.layers[0]?.transitionScale).toBeCloseTo(1.12);
  expect(mid.layers[1]?.transitionScale).toBeCloseTo(0.92);
  expect(mid.layers[0]?.opacity).toBeCloseTo(0.5);
  expect(mid.layers[1]?.opacity).toBeCloseTo(0.5);
  expect(mid.layers[0]?.transitionBlur).toEqual({ x: 15, y: 15 });
  expect(forward(60).layers).toMatchObject([{ clipId: 'b', transitionScale: 1, opacity: 1 }]);
  expect(renderFrameToHtml(forward(60))).not.toContain('feGaussianBlur');

  const reverse = await transition('zoom_through', 'down');
  const midRev = reverse(30);
  expect(midRev.layers[0]?.transitionScale).toBeCloseTo(0.92);
  expect(midRev.layers[1]?.transitionScale).toBeCloseTo(1.11);
});
