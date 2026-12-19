import { afterEach, expect, it, vi } from 'vitest';
import { VideoToolSchemas } from '@linetest/contracts';
import { coreDomain } from '../../../infra/ports.js';
import { prepareOffscreenFrames } from '../offscreen-renderer.js';
import { writeFramesRaw } from '../video/frame-writer.js';
import { averageExposure, exposeMotion, hasMotion, shutterOffsets } from '../video/motion-blur.js';
import { clip, createTempTracker } from './export-test-helpers.js';

const tracker = createTempTracker();
afterEach(() => tracker.cleanup());
const fps = { numerator: 30, denominator: 1 };
function square(x: number) {
  const bytes = Buffer.alloc(64 * 4);
  for (let i = 0; i < 64; i++)
    bytes.writeUInt32LE(i >= x && i < x + 12 ? 0xffffffff : 0xff000000, 4 * i);
  return bytes;
}

async function render(motionBlur: boolean, speed: number) {
  const work = coreDomain.create('快门', '16:9');
  work.fps = fps;
  const path = 'scenes/square.ts';
  work.tracks[0]?.clips.push(
    clip('square', { kind: 'custom_scene', runtime: 'svg', path, props: { speed } }, 0, 6000),
  );
  const signal = new AbortController().signal;
  const scenes = await prepareOffscreenFrames(
    work,
    { aspectRatio: '16:9', widthPx: 64, heightPx: 36 },
    signal,
    {
      directory: tracker.temporary(),
      stagedSources: new Map([
        [
          path,
          `export function renderFrame(ctx){return '<rect x="'+Math.round(ctx.timeSec*30*ctx.props.speed)+'" y="0" width="12" height="12"/>'}`,
        ],
      ]),
    },
  );
  const captureRaw = vi.fn(async (html: string) => {
    const x = html.match(/<rect x="(\d+)" y="0" width="12"/)?.[1];
    if (x === undefined) throw new Error('方块缺失');
    return square(Number(x));
  });
  const frames: Buffer[] = [];
  const evaluate = vi.spyOn(scenes, 'evaluateAt');
  await writeFramesRaw({
    scenes,
    signal,
    motionBlur,
    captureRaw,
    rasterizer: { captureRaw, capture: async () => Buffer.alloc(0), dispose() {} },
    write: async (_, bytes) => {
      frames.push(bytes);
    },
    progress() {},
  });
  return { frames, count: evaluate.mock.calls.length };
}

it('静止帧只求值一次，开关前后逐像素相同', async () => {
  const on = await render(true, 0);
  expect(on.count).toBe(3);
  expect(on.frames).toEqual((await render(false, 0)).frames);
  expect(hasMotion(Buffer.alloc(64 * 4), Buffer.alloc(64 * 4), 64)).toBe(false);
});

it('每帧平移 18 像素，收窄快门后覆盖 5 个位置，线性光平均后边缘单调', async () => {
  const on = await render(true, 18);
  expect(on.count).toBe(15);
  const row = on.frames[1];
  expect(row?.readUInt8(15 * 4)).toBe(0);
  expect(row?.readUInt8(20 * 4)).toBe(255);
  expect(Array.from({ length: 4 }, (_, i) => row?.readUInt8((16 + i) * 4))).toEqual([
    124, 170, 203, 231,
  ]);
  expect((await render(false, 18)).frames[1]).toEqual(square(18));
  expect((await render(true, 18)).frames).toEqual(on.frames);
});

it('透明红色按预乘覆盖率曝光，并保留中心字幕像素', () => {
  const clean = Buffer.from([0, 0, 128, 128, 0, 0, 0, 255]);
  const center = Buffer.from([0, 0, 128, 128, 255, 255, 255, 255]);
  const result = averageExposure(center, [clean, Buffer.alloc(8)]);
  expect([...result]).toEqual([0, 0, 64, 64, 255, 255, 255, 255]);
  expect(center[2]).toBe(128);
});

it('分数帧率对称取整，关闭参数经工具契约保留', () => {
  expect(shutterOffsets({ numerator: 24000, denominator: 1001 }, 5)).toEqual([
    -501, -250, 250, 501,
  ]);
  expect(VideoToolSchemas.export_work.input.parse({ motionBlur: false }).motionBlur).toBe(false);
});

it('每帧往复一像素的小循环不触发额外求值', async () => {
  const slow = await render(true, 1);
  expect(slow.count).toBe(3);
  expect(hasMotion(square(1), square(0), 64)).toBe(false);
});

it('随速度加密并收窄快门，细线亮度沿运动方向连续且没有分离峰', async () => {
  const counts: number[] = [];
  for (const speed of [6, 10, 18, 144, 576]) {
    const line = (ticks: number) => {
      const bytes = Buffer.alloc(256 * 4);
      bytes.writeUInt32LE(0xffffffff, 4 * (128 + Math.round((speed * ticks) / 2000)));
      return bytes;
    };
    const center = line(0);
    const sample = vi.fn(async (ticks: number) =>
      Math.abs((speed * ticks) / 2000) > 127 ? Buffer.alloc(256 * 4) : line(ticks),
    );
    const frame = await exposeMotion(center, center, sample, { fps, width: 256 });
    counts.push(sample.mock.calls.length);
    const alpha = Array.from({ length: 64 }, (_, i) => frame.readUInt8(4 * (96 + i) + 3));
    expect(alpha[32]).toBeGreaterThan(0);
    expect(alpha[32]).toBeLessThan(255);
    for (let i = 1; i <= 31; i++) {
      expect(alpha[32 + i]).toBe(alpha[32 - i]);
      expect(alpha[32 + i]).toBeLessThanOrEqual(alpha[33 - i] ?? -1);
    }
    expect(alpha.filter((a) => a > 0).length).toBeLessThanOrEqual(5);
  }
  expect(counts).toEqual([2, 5, 6, 9, 11]);
});

it('离散跳变即使收窄仍分离时只保留中心，试采次数有上限', async () => {
  const center = square(8);
  const sample = vi.fn(async () => square(40));
  expect(await exposeMotion(center, center, sample, { fps, width: 64 })).toBe(center);
  expect(sample.mock.calls.length).toBeLessThanOrEqual(10);
});
