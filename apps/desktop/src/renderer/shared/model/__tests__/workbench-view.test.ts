import { expect, it } from 'vitest';
import { tickFrame, frameTick } from '../workbench-view';
it('分数帧率按绝对帧号换算，保持整数刻度边界', () => {
  const fps = { numerator: 24000, denominator: 1001 };
  for (const frame of [0, 1, 23, 24000, 2500000])
    expect(tickFrame(frameTick(frame, fps), fps)).toBe(frame);
  expect(frameTick(24000, fps)).toBe(60060000);
});
