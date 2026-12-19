import { expect, it } from 'vitest';
import { findBuiltinStyleKit } from '@linetest/contracts';
import { evaluateHtmlCustomScene, MOTION_TOOLKIT } from '@linetest/scene-runtime';
import { buildBuiltinHtmlTemplate } from '../html-builtin/index.js';

function example(id: string, values: object, progress = 1, tall = true) {
  const { source, props } = buildBuiltinHtmlTemplate('html_' + id, values);
  const theme = findBuiltinStyleKit('style_' + id)?.visualTheme;
  if (!theme) throw Error('找不到配套风格');
  const frame = Math.round(179 * progress);
  const result = evaluateHtmlCustomScene(source, {
    frameIndex: frame,
    localFrame: frame,
    totalFrames: 180,
    progress,
    width: tall ? 1080 : 1920,
    height: tall ? 1920 : 1080,
    fps: { numerator: 30, denominator: 1 },
    timeSec: frame / 30,
    clipId: id,
    theme,
    props,
    motion: MOTION_TOOLKIT,
  });
  expect(result.issues).toEqual([]);
  expect(result.diagnostics).toEqual([]);
  return result.svg;
}

it('在闭区间内实际执行二分，命中 8 即停，找 13 保留四步不同的比较方向', () => {
  expect(example('bisect', { target: 8 }, 0)).toContain('第 1 次比较');
  expect(example('bisect', { target: 8 }, 1)).toContain('第 1 次比较');
  const steps = [0, 0.21, 0.41, 0.61].map((p) => example('bisect', { target: 13 }, p));
  expect(steps[0]).toContain('8 &lt; 13');
  expect(steps[1]).toContain('12 &lt; 13');
  expect(steps[2]).toContain('14 &gt; 13');
  expect(steps[3]).toContain('找到目标 13');
  for (let target = 1; target <= 15; target++)
    expect(example('bisect', { target })).toContain('找到目标 ' + target + '<');
  for (const target of [0, 16, 1.5])
    expect(() => buildBuiltinHtmlTemplate('html_bisect', { target })).toThrow();
});

it('同一条缓存路径可以演示来回两趟或只演示命中、未命中其中一种', () => {
  const miss = example('trace', { route: 'compare' }, 0.25);
  const hit = example('trace', { route: 'compare' }, 0.8);
  expect(miss).toContain('未命中 · 回源');
  expect(hit).not.toContain('未命中');
  expect(hit).toContain('命中 · 直接返回');
  expect(example('trace', { route: 'hit', cache: 'Redis' }, 0.1)).toContain('Redis');
  expect(example('trace', { route: 'miss' }, 1)).toContain('未命中');
});

it('任务数量按实际出队更新，Git 分叉未合并时不出现合并提交', () => {
  const values = { batch: 7, capacity: 2, task: '转码' };
  expect(example('queue', values, 0.31)).toContain('入队 7   /   出队 0');
  const end = example('queue', values);
  expect(end).toContain('>5</text>');
  expect(end).toContain('转码待处理');
  expect(example('queue', { batch: 2, capacity: 7 })).toContain('入队 2   /   出队 2');
  expect(example('branch', { outcome: 'open' })).not.toContain('合并提交');
  expect(example('branch', { outcome: 'merge' })).toContain('合并提交');
});

it.each([
  ['trace', { client: '新客户端', cache: '<缓存>' }],
  ['queue', { task: '<队列>' }],
  ['diff', { after: 'a < b && c' }],
  ['branch', { branch: '<分支>' }],
  ['retrieval', { evidence: '<原文>' }],
  ['bisect', { title: '<算法>' }],
] as const)('%s 的演示输入均为转义文字，横竖版收尾一致', (id, props) => {
  const raw = Object.values(props).at(-1) ?? '';
  for (const tall of [true, false]) {
    const tail = example(id, props, 1, tall);
    expect(tail).toContain('&lt;');
    expect(tail).not.toContain(raw);
    expect(tail).toBe(example(id, props, 0.96, tall));
    expect(tail).not.toBe(example(id, props, 0.1, tall));
  }
});
