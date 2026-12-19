import { afterEach, expect, it, vi } from 'vitest';
import { VideoToolSchemas } from '@linetest/contracts';
import { coreDomain } from '../../../infra/ports.js';
import { prepareOffscreenFrames } from '../offscreen-renderer.js';
import { writeFramesRaw } from '../video/frame-writer.js';
import { averageExposure, hasMotion, shutterOffsets } from '../video/motion-blur.js';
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

it('每帧平移 18 像素，半帧曝光覆盖 9 个位置，线性光平均后边缘单调', async () => {
  const on = await render(true, 18);
  expect(on.count).toBe(19);
  const row = on.frames[1];
  expect(row?.readUInt8(13 * 4)).toBe(0);
  expect(row?.readUInt8(22 * 4)).toBe(255);
  expect(Array.from({ length: 8 }, (_, i) => row?.readUInt8((14 + i) * 4))).toEqual([
    94, 130, 156, 178, 197, 213, 228, 242,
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
  expect(shutterOffsets({ numerator: 24000, denominator: 1001 })).toEqual([
    -556, -417, -278, -139, 139, 278, 417, 556,
  ]);
  expect(VideoToolSchemas.export_work.input.parse({ motionBlur: false }).motionBlur).toBe(false);
});
