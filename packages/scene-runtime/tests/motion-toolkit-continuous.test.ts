import { describe, expect, it } from 'vitest';
import {
  MOTION_TOOLKIT,
  cameraSequence,
  springPop,
  spotlightDim,
  stagger,
  sampleSpring,
} from '../src/index.js';

describe('MOTION_TOOLKIT 连续运镜与秒级编排原语', () => {
  it('beat 与 springAt 按绝对秒数确定性采样，开始前稳定为 0', () => {
    expect(MOTION_TOOLKIT.beat(1.0, 2.0, 0.5)).toBe(0);
    expect(MOTION_TOOLKIT.beat(2.25, 2.0, 0.5, 'linear')).toBeCloseTo(0.5, 5);
    expect(MOTION_TOOLKIT.beat(3.0, 2.0, 0.5)).toBe(1);

    expect(MOTION_TOOLKIT.springAt(1.9, 2.0)).toBe(0);
    expect(MOTION_TOOLKIT.springAt(2.4, 2.0)).toBeGreaterThan(0.5);
    expect(MOTION_TOOLKIT.springAt(4.0, 2.0)).toBeCloseTo(1, 2);
  });

  it('keyframes 与 camera2d 在多段关键帧间平滑插值并支持 Canvas 矩阵变换', () => {
    const v = MOTION_TOOLKIT.keyframes(1.5, [
      { at: 1, value: 10 },
      { at: 2, value: 30, ease: 'linear' },
      { at: 4, value: 50, ease: 'linear' },
    ]);
    expect(v).toBeCloseTo(20, 5);

    const cam = MOTION_TOOLKIT.camera2d(2.0, [
      { at: 0, x: 0.5, y: 0.5, zoom: 1.0 },
      { at: 4, x: 0.3, y: 0.4, zoom: 1.6, ease: 'linear' },
    ]);
    expect(cam.x).toBeCloseTo(0.4, 5);
    expect(cam.y).toBeCloseTo(0.45, 5);
    expect(cam.zoom).toBeCloseTo(1.3, 5);

    const calls: string[] = [];
    const fakeCtx = {
      translate: (x: number, y: number) => calls.push(`t:${Math.round(x)},${Math.round(y)}`),
      scale: (sx: number, sy: number) => calls.push(`s:${sx.toFixed(2)},${sy.toFixed(2)}`),
      rotate: (r: number) => calls.push(`r:${r.toFixed(2)}`),
    } as unknown as CanvasRenderingContext2D;
    cam.apply(fakeCtx, 1000, 500);
    expect(calls).toEqual(['t:500,250', 's:1.30,1.30', 't:-400,-225']);
  });

  it('squashStretch 与 pointerPath 保持起止态与点击波纹确定性', () => {
    const before = MOTION_TOOLKIT.squashStretch(0.1, 0.5);
    expect(before.scaleX).toBeGreaterThan(1.2);
    expect(before.scaleY).toBeLessThan(0.6);

    const settled = MOTION_TOOLKIT.squashStretch(3.0, 0.5);
    expect(settled.scaleX).toBeCloseTo(1, 2);
    expect(settled.scaleY).toBeCloseTo(1, 2);
    expect(settled.offsetY).toBeCloseTo(0, 5);

    const steps = [
      { at: 1.0, x: 0.2, y: 0.2 },
      { at: 2.0, x: 0.6, y: 0.8, click: true, ease: 'linear' as const },
    ];
    expect(MOTION_TOOLKIT.pointerPath(0.5, steps).visible).toBe(false);
    const mid = MOTION_TOOLKIT.pointerPath(1.5, steps);
    expect(mid.visible).toBe(true);
    expect(mid.x).toBeCloseTo(0.4, 5);
    expect(mid.y).toBeCloseTo(0.5, 5);
    expect(mid.pressing).toBe(0);

    const clicking = MOTION_TOOLKIT.pointerPath(2.07, steps);
    expect(clicking.pressing).toBeGreaterThan(0.8);
    expect(clicking.clickRipple).toBeGreaterThan(0.1);
    expect(clicking.clickRipple).toBeLessThan(0.3);
  });
});

describe('创意舞台的秒级动效', () => {
  const keys = [
    { at: 1, x: -0.1, zoom: 0.2 },
    { at: 2, x: 2, zoom: 3 },
    { at: 3 },
    { at: 4, y: 0, ease: 'easeOutExpo' },
  ] as const;

  it('多轴运镜继承缺项，保持首尾，按目标帧缓动并约束过冲', () => {
    expect(cameraSequence(0, [])).toEqual({ x: 0.5, y: 0.5, zoom: 1 });
    expect(cameraSequence(-1, keys)).toEqual({ x: 0, y: 0.5, zoom: 1 });
    expect(cameraSequence(1.25, keys)).toEqual({ x: 0.0625, y: 0.5, zoom: 1.125 });
    expect(cameraSequence(2.8, keys)).toEqual({ x: 1, y: 0.5, zoom: 3 });
    expect(cameraSequence(3.5, keys).y).toBeCloseTo(
      0.5 * (1 - MOTION_TOOLKIT.ease('easeOutExpo', 0.5)),
    );
    expect(cameraSequence(9, keys)).toEqual({ x: 1, y: 0, zoom: 3 });
    expect(
      cameraSequence(0.6, [
        { at: 0, zoom: 2 },
        { at: 1, x: 1, y: 0, zoom: 1, ease: 'easeOutBack' },
      ]),
    ).toEqual({ x: 1, y: 0, zoom: 1 });
  });

  it('倾角继承缺项，沿目标缓动插值，归零后恢复二维返回结构', () => {
    const frames = [
      { at: 0 },
      { at: 1, pitch: 60, yaw: -8, roll: 4 },
      { at: 2, yaw: Infinity },
      { at: 3, pitch: 0, roll: 0 },
    ];
    expect(cameraSequence(0.25, frames).tilt).toEqual({ pitch: 1.875, yaw: -0.5, roll: 0.25 });
    expect(cameraSequence(1.5, frames).tilt).toEqual({ pitch: 30, yaw: -4, roll: 4 });
    expect(cameraSequence(3, frames)).toEqual({ x: 0.5, y: 0.5, zoom: 1 });
  });

  it('弹入从零开始，有过冲，支持覆盖弹簧参数', () => {
    expect(springPop(1, 2)).toBe(0);
    expect(springPop(2, 2)).toBe(0);
    expect(springPop(2.2, 2)).toBeGreaterThan(1);
    expect(springPop(5, 2)).toBeCloseTo(1);
    const options = { stiffness: 250, damping: 20, mass: 2 };
    expect(springPop(2.125, 2, options)).toBe(sampleSpring(125, options));
  });

  it('压暗在区间内对称淡变，短区间缩短淡变，零淡变直接切换', () => {
    expect([0, 1, 1.125, 1.25, 2.875, 3, 4].map((t) => spotlightDim(t, 1, 3))).toEqual([
      1, 1, 0.61, 0.22, 0.61, 1, 1,
    ]);
    expect(spotlightDim(1.125, 1, 1.25, { dimOpacity: 0.4 })).toBe(0.4);
    expect(spotlightDim(1, 1, 2, { fadeSec: 0, dimOpacity: -1 })).toBe(0);
    expect(spotlightDim(1, 1, 1)).toBe(1);
  });

  it('按索引错峰支持缓动、瞬时切换和旧进度调用', () => {
    expect(stagger(2, 1.4, 1, 0.25, 1)).toBe(0);
    expect(stagger(2, 2, 1, 0.25, 1)).toBe(0.875);
    expect(stagger(2, 2, 1, 0.25, 1, 'linear')).toBe(0.5);
    expect(stagger(2, 2.1, 1, 0.25, 1, 'easeOutBack')).toBe(1);
    expect(stagger(2, 1.5, 1, 0.25, 0)).toBe(1);
    expect(stagger(0.5, 1, 3)).toBeCloseTo(0.5);
    expect(stagger(0.5, 1, 3, 0.3)).toBeCloseTo(0.5);
  });

  it('同一套冻结工具乱序抽样与顺序抽样结果一致', () => {
    const m = MOTION_TOOLKIT;
    const sample = (t: number) => [
      m.cameraSequence(t, keys),
      m.springPop(t, 1),
      m.spotlightDim(t, 1, 2),
      m.stagger(1, t, 1, 0.05, 1, 'easeOutElastic'),
    ];
    const times = [0, 1.125, 1.26, 2, 3.8, 5];
    const ordered = times.map(sample);
    expect(times.reverse().map(sample)).toEqual(ordered.reverse());
  });
});
