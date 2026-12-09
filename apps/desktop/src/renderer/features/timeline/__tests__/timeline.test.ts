import { expect, it } from 'vitest';
import { DesktopRequestSchema } from '@linetest/contracts';
import { command } from '../../../shared/model';
import { attachAnchor, detachAnchor, gestureCommand, splitAt } from '../timeline-snap';
const timing = {
  clipId: 'sample',
  trackId: 'main',
  range: { startTick: 60000, endTick: 180000 },
  startFrame: 30,
  endFrame: 90,
};
it('移动按切点吸附，左右修剪夹紧在原片段内', () => {
  const move = gestureCommand('move', timing, 1998, [62000], 3, 'overlay');
  expect(move).toEqual({
    type: 'move_clip',
    clipId: 'sample',
    trackId: 'overlay',
    startTick: 62000,
  });
  const left = gestureCommand('left', timing, 15000, [], 0),
    right = gestureCommand('right', timing, -200000, [], 0);
  expect(left).toMatchObject({ range: { startTick: 75000, endTick: 180000 } });
  expect(right).toMatchObject({ range: { startTick: 60000, endTick: 60001 } });
  for (const cmd of [move, left, right])
    expect(DesktopRequestSchema.parse(command(cmd))).toEqual(command(cmd));
});

it('切分和挂靠保留目标片段和语义锚点', () => {
  expect(DesktopRequestSchema.parse(splitAt('sample', 120000, 'after'))).toMatchObject({
    command: { clipId: 'sample', atTick: 120000, newClipId: 'after' },
  });
  const anchor = attachAnchor('sample', 'voice', 'word');
  expect(DesktopRequestSchema.parse(anchor)).toMatchObject({
    command: { clipId: 'sample', anchor: { targetClipId: 'voice', cueId: 'word' } },
  });
  const detach = detachAnchor('sample');
  expect(DesktopRequestSchema.parse(detach)).toMatchObject({
    command: { clipId: 'sample', anchor: null },
  });
});

it('出点靠近词节点时吸附，关闭吸附后相同位移保留原始刻度', () => {
  expect(gestureCommand('move', timing, 1998, [182000], 3)).toMatchObject({ startTick: 62000 });
  expect(gestureCommand('move', timing, 1998, [], 3)).toMatchObject({ startTick: 61998 });
  expect(gestureCommand('right', timing, -1998, [178000], 3)).toMatchObject({
    range: { endTick: 178000 },
  });
  expect(gestureCommand('right', timing, -1998, [], 3)).toMatchObject({
    range: { endTick: 178002 },
  });
});

it('传入目标轨道已占区间时，移动自动避让且修剪不穿透邻居', () => {
  const occupied = [
    { startTick: 0, endTick: 60000 },
    { startTick: 180000, endTick: 300000 },
  ];
  expect(gestureCommand('move', timing, 150000, [], 0, 'main', occupied)).toMatchObject({
    startTick: 300000,
  });
  expect(
    gestureCommand('left', timing, -50000, [], 0, 'main', [{ startTick: 0, endTick: 60000 }]),
  ).toMatchObject({ range: { startTick: 60000, endTick: 180000 } });
});
