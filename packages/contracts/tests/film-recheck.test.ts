import { expect, it } from 'vitest';
import { VideoToolSchemas } from '../src/index.js';

const { input } = VideoToolSchemas.delegate_task;
const task = '复查动作与前后的衔接';
const continuation = { task, continueTaskId: 'review-1' };
const recheck = {
  rangesSec: [
    [0, 0.5],
    [2, 3],
  ],
  cardId: 'new',
  aspectRatio: '9:16',
};

it('增量审片只接受原审片任务的追问，跨桥重复解析保留新目标和时段', () => {
  const request = { ...continuation, recheck };
  expect(input.parse(input.parse(request))).toEqual(request);
  expect(input.safeParse({ task, recheck }).success).toBe(false);
  expect(input.safeParse({ ...request, role: 'research' }).success).toBe(false);
  expect(input.safeParse({ ...request, role: 'review' }).success).toBe(true);
  expect(input.parse(continuation)).toEqual(continuation);
});

it('拒绝空区间、倒序、负时间和混合投影，不会悄悄退回全片或生效版', () => {
  for (const invalid of [
    { rangesSec: [] },
    { rangesSec: [[1, 1]] },
    { rangesSec: [[2, 1]] },
    { rangesSec: [[-1, 0.5]] },
    { ...recheck, planId: 'plan' },
    { ...recheck, clipId: 'old' },
  ])
    expect(input.safeParse({ ...continuation, recheck: invalid }).success).toBe(false);
});

it('只有明确的首次生效版审片可请求全景，不给追问或其他角色自动看全片', () => {
  const full = { task, role: 'review', overview: true };
  expect(input.parse(input.parse(full))).toEqual(full);
  expect(input.safeParse({ ...full, role: 'research' }).success).toBe(false);
  expect(input.safeParse({ ...full, ...continuation }).success).toBe(false);
  expect(input.safeParse({ ...full, ...continuation, recheck }).success).toBe(false);
  expect(input.parse({ task, role: 'review' }).overview).toBeUndefined();
});
