import { expect, it } from 'vitest';
import { layoutIntervals } from '../video-tools/read/html-layout-scan.js';
import { extractQualitySignals } from '../runtime/quality-signals.js';

const issue = { kind: 'text_overlap' as const, elementIds: ['a', 'b'], message: '重叠' };

it('连续帧忽略节点顺序，隔帧、跨片段或不同类型重新计段', () => {
  const scan = layoutIntervals();
  scan.append('x', 60, 2, issue);
  scan.append('x', 61, 61 / 30, { ...issue, elementIds: ['b', 'a'] });
  scan.append('y', 61, 61 / 30, issue);
  scan.append('x', 61, 61 / 30, { ...issue, kind: 'pointer_offscreen' });
  scan.append('x', 63, 2.1, issue);
  const motion = scan.result();
  expect(motion.layoutIssues).toMatchObject([
    { clipId: 'x', fromSec: 2, toSec: 61 / 30 },
    { clipId: 'y', fromSec: 61 / 30, toSec: 61 / 30 },
    { kind: 'pointer_offscreen' },
    { clipId: 'x', fromSec: 2.1, toSec: 2.1 },
  ]);
  expect(extractQualitySignals('preview_canvas', {}, { motion }).hard).toEqual([
    'text_overlap',
    'pointer_offscreen',
  ]);
});

it('超过 20 条截断，已收录的区间仍合并到末帧', () => {
  const scan = layoutIntervals();
  for (let i = 0; i < 20; i++) scan.append('x', 0, 0, { ...issue, elementIds: [String(i)] });
  expect(scan.result()).not.toHaveProperty('layoutTruncated');
  scan.append('x', 0, 0, issue);
  scan.append('x', 1, 1 / 30, { ...issue, elementIds: ['0'] });
  expect(scan.result().layoutIssues).toHaveLength(20);
  expect(scan.result().layoutTruncated).toBe(true);
  expect(scan.result().layoutIssues[0]?.toSec).toBe(1 / 30);
});
