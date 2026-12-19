import { expect, it } from 'vitest';
import { prepareWorkScenes } from '@linetest/scene-runtime';
import { coreDomain } from '../../../infra/ports.js';
import { classifyMotion, updateLuma } from '../rasterizer/motion-check.js';
import { clip, staticScene } from './export-test-helpers.js';

async function prepared(
  kind?: 'fade' | 'push' | 'zoom_through' | 'whip_pan',
  durationTicks = 12_000,
) {
  const work = coreDomain.create('逐帧差分', '16:9');
  work.tracks[0]?.clips.push(
    clip('a', staticScene, 0, 60_000),
    clip('b', staticScene, 60_000, 120_000),
  );
  if (kind) {
    work.transitions.push({
      id: 'ab',
      kind,
      fromClipId: 'a',
      toClipId: 'b',
      durationTicks,
    });
  }
  return prepareWorkScenes(work, coreDomain.resolve(work));
}

function differences(paint: (frame: Buffer, index: number) => void) {
  const previous = new Uint8Array(100);
  return Array.from({ length: 14 }, (_, i) => {
    const frame = Buffer.alloc(400);
    paint(frame, i);
    return updateLuma(previous, frame);
  }).slice(1);
}

it('按 BGRA 亮度过滤轻微色差，不把透明度变化或等于阈值的像素算进去', () => {
  const gray = new Uint8Array(4);
  const frame = Buffer.from([0, 0, 0, 255, 24, 24, 24, 255, 25, 25, 25, 255, 0, 0, 255, 255]);
  expect(updateLuma(gray, frame)).toBe(0.5);
  expect([...gray]).toEqual([0, 24, 25, 76]);
  expect(updateLuma(gray, frame)).toBe(0);
});

it('持续平移每帧改变一成像素，窗口首尾也不报跳变', async () => {
  const ratios = differences((frame, i) => frame.fill(255, i * 20, i * 20 + 80));
  expect(ratios.every((r) => r === 0.1)).toBe(true);
  expect(classifyMotion(await prepared(), { startFrame: 0 }, ratios)).toEqual({
    jumps: [],
    cuts: [],
  });
});

it('单帧出现色块只报一次，按变化后的帧给出作品时间与片段内时间', async () => {
  const ratios = differences((frame, i) => {
    if (i >= 7) frame.fill(255, 0, 160);
  });
  expect(classifyMotion(await prepared(), { startFrame: 38 }, ratios)).toEqual({
    jumps: [{ atSec: 1.5, clipId: 'b', localSec: 0.5, changedPct: 40 }],
    cuts: [],
  });
});

it('面积和邻域倍数均包含下限，候选帧对不参与两侧中位数', async () => {
  const work = await prepared();
  const events = (ratio: number, neighbor: number) =>
    classifyMotion(work, { startFrame: 0 }, [
      0,
      0,
      0,
      0,
      0,
      ratio,
      neighbor,
      neighbor,
      neighbor,
      neighbor,
      neighbor,
    ]);
  expect(events(0.1, 0.05).jumps).toHaveLength(1);
  expect(events(0.1, 0.051).jumps).toHaveLength(0);
  expect(events(0.099, 0).jumps).toHaveLength(0);
});

it('同一主轨的硬切单列，有转场的交界仍计入跳变', async () => {
  const ratios = differences((frame, i) => {
    if (i >= 7) frame.fill(255);
  });
  expect(classifyMotion(await prepared(), { startFrame: 23 }, ratios)).toEqual({
    jumps: [],
    cuts: [{ atSec: 1, fromClipId: 'a', toClipId: 'b', changedPct: 100 }],
  });
  expect(classifyMotion(await prepared('fade'), { startFrame: 23 }, ratios)).toEqual({
    jumps: [{ atSec: 1, clipId: 'b', localSec: 0, changedPct: 100 }],
    cuts: [],
  });
});

it('片段进出硬切按面积识别，单侧持续运动不掩盖切点，指定范围仍要求突变', async () => {
  const work = await prepared();
  for (const [clipId, startFrame, ratios] of [
    ['a', 27, [0.1, 0.1, 0.23]],
    ['b', 29, [0.23, 0.1, 0.1]],
  ] as const) {
    expect(classifyMotion(work, { startFrame, clipId }, ratios)).toEqual({
      jumps: [],
      cuts: [{ atSec: 1, fromClipId: 'a', toClipId: 'b', changedPct: 23 }],
    });
    expect(classifyMotion(work, { startFrame }, ratios).cuts).toEqual([]);
  }
  expect(classifyMotion(work, { startFrame: 29, clipId: 'b' }, [0.099]).cuts).toEqual([]);
});

it('转场接口的突变归变化后的片段，进入和离开体检均从后段零秒定位', async () => {
  const work = await prepared('fade');
  for (const clipId of ['a', 'b']) {
    expect(classifyMotion(work, { startFrame: 29, clipId }, [0.4])).toEqual({
      jumps: [{ atSec: 1, clipId: 'b', localSec: 0, changedPct: 40 }],
      cuts: [],
    });
  }
});

// 30 fps 下转场覆盖帧 [30, 36)，进入和离开的差分分别落在第 30 和 36 帧。
it.each(['push', 'zoom_through', 'whip_pan'] as const)(
  '%s 前后静止时，进出边界与窗口内持续的大幅运动都不报跳变',
  async (kind) => {
    const work = await prepared(kind);
    const motion = [0.3, 0.15, 0.2, 0.24, 0.26, 0.18, 0.3];
    const still = [0, 0, 0, 0, 0];
    expect(classifyMotion(work, { startFrame: 24 }, [...still, ...motion, ...still])).toEqual({
      jumps: [],
      cuts: [],
    });
  },
);

it('窗口内孤立尖峰和进出边界的整屏换画仍报跳变', async () => {
  const work = await prepared('push');
  for (const offset of [0, 3, 6]) {
    const ratios = Array<number>(7).fill(offset === 3 ? 0.05 : 0.3);
    ratios[offset] = offset === 3 ? 0.4 : 1;
    expect(classifyMotion(work, { startFrame: 29 }, ratios).jumps).toEqual([
      {
        atSec: (30 + offset) / 30,
        clipId: 'b',
        localSec: offset / 30,
        changedPct: offset === 3 ? 40 : 100,
      },
    ]);
  }
});

it('极短转场只用可见的同窗差分，检查范围仅含接口时仍保留明显突变', async () => {
  const work = await prepared('zoom_through', 2_000);
  const inspect = (ratios: number[]) => classifyMotion(work, { startFrame: 29 }, ratios).jumps;
  expect(inspect([0.25, 0.2, 0, 0, 0, 0])).toEqual([]);
  expect(inspect([0.3, 1])).toHaveLength(1);
  expect(inspect([0.05, 0.4])).toHaveLength(1);
  expect(inspect([0.3])).toEqual([]);
  expect(inspect([0.4])).toHaveLength(1);
  expect(inspect([0, 0, 0.15, 0, 0])).toHaveLength(1);
});
