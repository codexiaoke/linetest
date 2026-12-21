import { describe, expect, it, vi } from 'vitest';
import { SurfaceHost } from '../src/browser.js';
import {
  evaluateCustomScene,
  evaluateHtmlCustomScene,
  MOTION_TOOLKIT,
  compileCustomSceneModule,
  createDeterministicRng,
} from '../src/index.js';
import {
  buildCommonFrameFields,
  createSurfaceSceneAssets,
} from '../src/custom-scene/surface-assets.js';
import { theme } from './fixtures.js';

const { pathLength, pathPoint, pathPoints, morphPath } = MOTION_TOOLKIT;
const square = 'M0 0H10V10H0Z';
const circle = 'M10 0A10 10 0 0 1 -10 0a10 10 0 0120 0Z';

describe('SVG 弧长采样', () => {
  it('直线按弧长取点并夹住两端，角度用弧度表示', () => {
    const d = 'M-2 1l3 4';
    const angle = Math.atan2(4, 3);
    expect(pathLength(d)).toBe(5);
    expect(pathPoint(d, -1)).toEqual({ x: -2, y: 1, angle });
    expect(pathPoint(d, 0.5)).toEqual({ x: -0.5, y: 3, angle });
    expect(pathPoint(d, 1.1)).toEqual({ x: 1, y: 5, angle });
    expect(pathPoint('M5 6L5 6Z', 1)).toEqual({ x: 5, y: 6, angle: 0 });
  });

  it('圆弧与解析解一致，支持紧排标志、半径修正、旋转和反向大弧', () => {
    expect(pathLength(circle)).toBeCloseTo(20 * Math.PI, 3);
    const p = pathPoint(circle, 0.125);
    expect(p.x).toBeCloseTo(Math.sqrt(50), 4);
    expect(p.y).toBeCloseTo(Math.sqrt(50), 4);
    expect(p.angle).toBeCloseTo((3 * Math.PI) / 4, 5);
    expect(pathLength('M0 0A1 1 0 0 1 10 0')).toBeCloseTo(5 * Math.PI, 3);
    expect(pathLength('M10 0A10 10 0 1 0 0 10')).toBeCloseTo(15 * Math.PI, 3);
    const ellipse = pathPoint('M0 -20A20 10 90 0 1 0 20', 0.5);
    expect(ellipse.x).toBeCloseTo(10, 4);
    expect(ellipse.y).toBeCloseTo(0, 4);
    expect(pathLength('M0 0a0 3 0 0 0 3 4')).toBe(5);
  });

  it('三次曲线弧长相对误差小于 0.5%，平滑命令只反射同类控制点', () => {
    const cubic = 'M0 0C0 100 100 100 100 0';
    expect(Math.abs(pathLength(cubic) / 200 - 1)).toBeLessThan(0.005);
    expect(pathPoint(cubic, 0.5).angle).toBeCloseTo(0, 5);
    expect(pathPoint(cubic, 0.5).y).toBeCloseTo(75, 4);
    const smooth = 'M0 0c0 10 10 10 10 0s10 -10 10 0q5 10 10 0t10 0S50 10 50 0T60 0';
    const explicit =
      'M0 0C0 10 10 10 10 0 10 -10 20 -10 20 0Q25 10 30 0 35 -10 40 0C40 0 50 10 50 0Q50 0 60 0';
    expect(pathPoints(smooth, 51)).toEqual(pathPoints(explicit, 51));
  });

  it('闭合回到子路径起点，移笔跳过空白，不参与长度与插值', () => {
    expect(pathLength('m1,2 3,0 0,4z m10 0 h5v-5')).toBe(22);
    const d = 'M0 0H10M1e2-2V8';
    expect(pathLength(d)).toBe(20);
    expect(pathPoint(d, 0.5)).toEqual({ x: 10, y: 0, angle: 0 });
    expect(pathPoint(d, 0.75)).toEqual({ x: 100, y: 3, angle: Math.PI / 2 });
    expect(pathPoint('M0 0M4 4l.5-.5', 0)).toEqual({ x: 4, y: 4, angle: -Math.PI / 4 });
  });

  it('区间包含两端，支持单点、倒序、零跨度和点数上限', () => {
    const d = 'M0 0H10V30';
    expect(pathPoints(d, 3, 0.125, 0.625)).toEqual([
      { x: 5, y: 0 },
      { x: 10, y: 5 },
      { x: 10, y: 15 },
    ]);
    expect(pathPoints(d, 1, 0.5)).toEqual([{ x: 10, y: 10 }]);
    expect(pathPoints(d, 3, 2, -1)).toEqual(pathPoints(d, 3).reverse());
    expect(pathPoints(d, 2, 0, 0)).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ]);
    const many = pathPoints(d, 999999);
    expect(many).toHaveLength(2048);
    expect(many.at(-1)).toEqual({ x: 10, y: 30 });
  });

  it.each([
    '',
    'L0 0',
    'M0',
    'M,,0 1',
    'M1 1,',
    'M0 0L1Z',
    'M0 0Z1',
    'M1 2X3 4',
    'M0 0A1 2 0 2 0 3 4',
    'M0 0a-1 2 0 0 1 3 4',
    'M1e999 0',
    'M0 0LNaN 1',
  ])('非法路径给出中文错误 %s', (d) => {
    expect(() => pathLength(d)).toThrow(/路径无效/);
    expect(() => morphPath(square, d, 0)).toThrow(/路径无效/);
  });

  it('拒绝非有限比例、非法点数、开放轮廓与不匹配的子路径', () => {
    expect(() => pathPoint(square, NaN)).toThrow(/有限/);
    expect(() => pathPoints(square, 3, 0, Infinity)).toThrow(/有限/);
    for (const count of [0, -5, 2.5, Infinity])
      expect(() => pathPoints(square, count)).toThrow(/正整数/);
    expect(() => morphPath(square, 'M0 0L1e200 0L0 1Z', 0.5)).toThrow(/范围/);
    expect(() => morphPath(square, circle, NaN)).toThrow(/有限/);
    expect(() => morphPath('M0 0L10 10', circle, 0.5)).toThrow(/闭合/);
    expect(() => morphPath(square + square, circle, 0.5)).toThrow(/数量/);
  });
});

describe('闭合形状插值与帧确定性', () => {
  it('两端准确保留原路径，中间帧实际变形，多个轮廓逐一对应', () => {
    const target = 'm10 0h10v10h-10z';
    expect(morphPath(square, target, 0)).toBe(square);
    expect(morphPath(square, target, 1)).toBe(target);
    expect(morphPath(square, target, -1)).toBe(square);
    expect(morphPath(square, target, 2)).toBe(target);
    const mid = morphPath(square, target, 0.5);
    expect(pathLength(mid)).toBeCloseTo(40);
    expect(pathPoint(mid, 0).x).toBeCloseTo(5);
    expect(pathLength(morphPath(square + square, square + square, 0.5))).toBeCloseTo(80);
  });

  it('曲线乱序求值、修改返回点和超过 64 项淘汰后逐字相同', () => {
    const frame = (t: number) => {
      const d = morphPath(square, circle, t);
      return { d, point: pathPoint(d, t), points: pathPoints(circle, 9, 0, t) };
    };
    const first = frame(0.25);
    frame(0.8);
    const copy = frame(0.25);
    copy.point.x = 100;
    copy.points.splice(0);
    expect(frame(0.25)).toEqual(first);
    for (let i = 1; i <= 65; i++) morphPath(square, `M${i} 0l1 1h-1Z`, 0.5);
    expect(frame(0.25)).toEqual(first);
  });
});

const context = {
  clipId: 'test',
  frameIndex: 15,
  localFrame: 15,
  totalFrames: 31,
  timeSec: 0.5,
  progress: 0.5,
  width: 100,
  height: 100,
  fps: { numerator: 30, denominator: 1 },
  theme,
  props: {},
};
const draw = `export function renderFrame(ctx) {
  const m = ctx.motion;
  const d = m.morphPath('${square}', 'M10 0H20V10H10Z', ctx.progress);
  const length = m.pathLength(d);
  const p = m.pathPoint(d, 0.25);
  const end = m.pathPoints(d, 3, 0, 0.5)[2];`;

it('SVG 和 HTML 通过真实编译、上下文注入和求值使用路径工具', () => {
  const svg = draw + 'return "<text>" + [length, p.x, end.x, end.y].join(",") + "</text>";}';
  expect(evaluateCustomScene(svg, context).svg).toBe('<text>40,15,15,10</text>');
  const html = draw + 'return "<p>" + [length, p.x, end.x, end.y].join(",") + "</p>";}';
  expect(evaluateHtmlCustomScene(html, context).svg).toContain('40,15,15,10');
});

it('Canvas 2D 宿主编译并调用画面函数，仅模拟画布读写', async () => {
  const fillRect = vi.fn();
  const canvas = { fillRect, setTransform: vi.fn(), clearRect: vi.fn(), drawImage: vi.fn() };
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => canvas }) });
  const host = new SurfaceHost();
  try {
    await host.withRenderedFrame(
      { ...context, runtime: 'canvas2d', path: 'scenes/demo.ts' },
      draw + 'ctx.ctx2d.fillRect(length, p.x, end.x, end.y);}',
      () => undefined,
    );
    expect(fillRect).toHaveBeenCalledWith(40, 15, 15, 10);
  } finally {
    host.dispose();
    vi.unstubAllGlobals();
  }
});

it('Three 模块使用宿主共用帧字段求值，不要求 WebGL 上下文', () => {
  const mod = compileCustomSceneModule(draw + 'return [length, p.x, end.x, end.y];}', 'three');
  const assets = createSurfaceSceneAssets(undefined, {
    bitmaps: new Set(),
    textures: new Set(),
    composers: new Set(),
  });
  const fields = buildCommonFrameFields(
    { ...context, runtime: 'three', path: 'scenes/demo.ts' },
    { ...context, frameRand: createDeterministicRng(1) },
    assets,
  );
  expect(mod.renderFrame(fields)).toEqual([40, 15, 15, 10]);
});
