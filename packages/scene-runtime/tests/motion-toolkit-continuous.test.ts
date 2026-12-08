import { describe, expect, it } from 'vitest';
import { MOTION_TOOLKIT } from '../src/motion-toolkit.js';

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
