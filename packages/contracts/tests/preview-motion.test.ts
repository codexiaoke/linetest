import { expect, it } from 'vitest';
import { VideoToolSchemas } from '../src/index.js';

const { input, output } = VideoToolSchemas.preview_canvas;

it('逐帧体检只接受一个范围，长区间留给宿主按作品帧率截断，桥接复验不改变参数', () => {
  for (const target of [
    { clipId: 'scene', cardId: 'card' },
    { rangeSec: [3, 68], planId: 'p' },
  ]) {
    const args = { motionCheck: true, ...target };
    const checked = input.parse(args);
    expect(checked).toMatchObject(args);
    expect(input.parse(checked)).toStrictEqual(checked);
  }
  expect(input.safeParse({ motionCheck: true }).success).toBe(false);
  expect(input.safeParse({ motionCheck: true, clipId: 'a', rangeSec: [1, 2] }).success).toBe(false);
  expect(input.safeParse({ motionCheck: 'true', clipId: 'a' }).success).toBe(false);
  for (const conflict of [
    { video: true },
    { atSec: [0] },
    { strategy: 'review' },
    { sampleCount: 3 },
    { saveOnly: true },
    { maxEdge: 960 },
    { fps: 30 },
    { includeAudio: false },
    { cutId: 'c' },
  ]) {
    expect(() => input.parse({ motionCheck: true, clipId: 'a', ...conflict })).toThrow(
      '分两次调用',
    );
  }
});

it('体检回执独立校验帧窗、百分比、切点和片段内时间，不混入图像或路径', () => {
  const motion = {
    rangeSec: [3, 33],
    fps: 30,
    checkedFrames: 900,
    elapsedMs: 123,
    truncated: true,
    jumps: [{ atSec: 4, clipId: 'a', localSec: 1, changedPct: 24.5 }],
    cuts: [{ atSec: 6, fromClipId: 'a', toClipId: 'b', changedPct: 100 }],
  };
  expect(output.parse({ motion })).toEqual({ motion });
  expect(output.safeParse({ motion, frames: [] }).success).toBe(false);
  for (const invalid of [
    { rangeSec: [4, 4] },
    { checkedFrames: 1.2 },
    { elapsedMs: -1 },
    { truncated: 'true' },
    { jumps: [{ ...motion.jumps[0], localSec: -1 }] },
    { cuts: [{ ...motion.cuts[0], changedPct: 101 }] },
    { cuts: motion.jumps },
  ])
    expect(output.safeParse({ motion: { ...motion, ...invalid } }).success).toBe(false);
});

it('截图对照只接受一个抽帧时刻和画布内的正面积窗口，重复解析保留所有选项', () => {
  const compareWith = { assetId: 'shot', region: [0.1, 0.25, 0.9, 0.75], ignoreCamera: true };
  const args = { compareWith, atSec: [0], cardId: 'card' };
  const parsed = input.parse(args);
  expect(parsed).toMatchObject(args);
  expect(input.parse(parsed)).toStrictEqual(parsed);
  expect(() => input.parse({ compareWith })).toThrow(/atSec/);
  expect(() => input.parse({ ...args, atSec: [1, 2] })).toThrow(/atSec/);
  for (const extra of [
    { video: true },
    { motionCheck: true },
    { clipId: 'clip' },
    { rangeSec: [1, 2] },
    { saveOnly: true },
  ]) {
    expect(() => input.parse({ ...args, ...extra })).toThrow(/截图对照/);
  }
  for (const region of [
    [0, 0, 1],
    [-0.1, 0, 0.5, 0.5],
    [0, 0, 0, 1],
    [0, 0, 1, -1],
    [0.2, 0, 0.9, 1],
    [0, 0.25, 0.5, 0.76],
  ]) {
    expect(() => input.parse({ ...args, compareWith: { ...compareWith, region } })).toThrow(
      /region/,
    );
  }
});
