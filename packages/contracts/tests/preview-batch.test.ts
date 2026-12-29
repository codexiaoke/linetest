import { expect, it } from 'vitest';
import { VideoToolSchemas } from '../src/index.js';

const { input, output } = VideoToolSchemas.preview_canvas;
const detail = { atSec: [0, 0.1], region: [0, 0, 0.4, 1] };
const range = { rangeSec: [2, 3], sampleCount: 6 };
const batch = [detail, range];

it('跨桥两次解析仍保留多组选区，同一批只允许一个目标和一份帧预算', () => {
  const args = { batch, planId: 'pending', aspectRatio: '9:16' };
  expect(input.parse(input.parse(args))).toMatchObject(args);
  expect(input.safeParse({ batch: [detail, { ...range, sampleCount: 14 }] }).success).toBe(true);
  for (const conflict of [
    { video: true },
    { atSec: [0] },
    { sampleCount: 4 },
    { rangeSec: [1, 2] },
    { clipId: 'one' },
    { motionCheck: true },
    { saveOnly: true },
    { region: detail.region },
    { strategy: 'review' },
    { compareWith: { assetId: 'ref' } },
    { cardId: 'a', planId: 'b' },
  ])
    expect(input.safeParse({ batch, ...conflict }).success).toBe(false);
});

it('拒绝混用时间、跨组偷换投影、越界选区和超额采样，不能静默改成全景', () => {
  for (const invalid of [
    [],
    [range],
    Array(5).fill(detail),
    [detail, { ...range, sampleCount: 15 }],
    [range, {}],
    [range, { ...detail, cardId: 'other' }],
    [range, { ...detail, sampleCount: 2 }],
    [range, { ...detail, region: [0, 0.6, 1, 0.5] }],
    [range, { ...detail, ...range }],
    [detail, { rangeSec: [2, 1] }],
    [range, { atSec: [] }],
  ])
    expect(input.safeParse({ batch: invalid }).success).toBe(false);
});

it('每组一张图，组内实际帧数必须和回执吻合，纯文本不能夹带图片', () => {
  const frames = [0, 1].map((frameIndex) => ({ frameIndex, timeSec: frameIndex / 30, issues: [] }));
  const sheet = { frameCount: 1, image: { mimeType: 'image/jpeg', data: 'AQID' } };
  const result = { mode: 'batch', frames, sheets: [sheet, sheet] };
  expect(output.safeParse(result).success).toBe(true);
  expect(output.safeParse({ ...result, frames: frames.slice(1) }).success).toBe(false);
  expect(output.safeParse({ ...result, mode: 'frames' }).success).toBe(false);
  expect(output.safeParse({ ...result, sheets: [sheet, { frameCount: 1 }] }).success).toBe(false);
});
