import { expect, it } from 'vitest';
import { ClipSchema, DesktopRequestSchema } from '@linetest/contracts';
import { command, type TrackView } from '../../../shared/model';
import {
  attachAnchor,
  collectAnchorGroups,
  detachAnchor,
  gestureCommand,
  isPunctuationOnlyToken,
  resolveBoundAnchorLabel,
  splitAt,
} from '../timeline-snap';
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

it('台词对齐分组自动过滤纯标点词、保留显式提示点并支持按句题与关键词检索', () => {
  expect(isPunctuationOnlyToken('，')).toBe(true);
  expect(isPunctuationOnlyToken('。！？')).toBe(true);
  expect(isPunctuationOnlyToken('  ')).toBe(true);
  expect(isPunctuationOnlyToken('模型')).toBe(false);
  expect(isPunctuationOnlyToken('A100')).toBe(false);

  const voiceTrack: TrackView = {
    id: 'voice-test',
    kind: 'voice',
    title: '旁白',
    clips: [
      ClipSchema.parse({
        id: 'v1',
        title: '芯片在等什么',
        range: { startTick: 0, endTick: 180000 },
        activeTakeId: 't1',
        takes: [
          {
            id: 't1',
            label: '默认',
            payload: {
              kind: 'narration',
              text: '模型吐字慢，芯片却在等数据。',
              words: [
                { id: 'w1', text: '模型', startTick: 0, endTick: 30000 },
                { id: 'w2', text: '，', startTick: 30000, endTick: 36000 },
                { id: 'w3', text: '芯片', startTick: 36000, endTick: 66000 },
                { id: 'w4', text: '。', startTick: 66000, endTick: 72000 },
              ],
            },
          },
        ],
        cues: [{ id: 'c1', label: '重点停顿', atTick: 12000 }],
      }),
    ],
  };

  const groups = collectAnchorGroups([voiceTrack], 'main-clip');
  expect(groups).toHaveLength(1);
  expect(groups[0]?.targetClipTitle).toBe('芯片在等什么');
  expect(groups[0]?.items.map((i) => [i.kind, i.text])).toEqual([
    ['cue', '重点停顿'],
    ['word', '模型'],
    ['word', '芯片'],
  ]);

  // 排除自身片段
  expect(collectAnchorGroups([voiceTrack], 'v1')).toEqual([]);

  // 按关键词搜索只保留匹配词
  const byWord = collectAnchorGroups([voiceTrack], 'main-clip', '芯片');
  expect(byWord[0]?.items.map((i) => i.text)).toEqual(['重点停顿', '模型', '芯片']); // 句题匹配时展示整句词点
  const byExactWord = collectAnchorGroups([voiceTrack], 'main-clip', '模型');
  expect(byExactWord[0]?.items.map((i) => i.text)).toEqual(['模型']);

  // 已绑定标点词也能正常回显
  expect(
    resolveBoundAnchorLabel([voiceTrack], { targetClipId: 'v1', cueId: 'w2', offsetTicks: 0 }),
  ).toEqual({ clipTitle: '芯片在等什么', text: '，' });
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
