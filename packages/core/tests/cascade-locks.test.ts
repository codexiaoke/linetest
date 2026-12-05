import { expect, it } from 'vitest';
import { EditProposalSchema, type ProposedCommand } from '@linetest/contracts';
import {
  createModificationCard,
  evaluateProposalLocks,
  executeWorkCommand,
  reconcilePendingCards,
  tuneModificationCard,
} from '../src/index.js';
import { clip, primitive, track, work } from './fixtures.js';

function anchoredWork() {
  const voice = clip('声', 100);
  voice.takes.push({
    id: '空',
    label: '无词表',
    payload: { kind: 'narration', text: '', words: [] },
  });
  const anchor = { targetClipId: voice.id, cueId: 'first', offsetTicks: 0 };
  const follower = clip('跟随', 110);
  follower.anchor = anchor;
  const elementAnchor = { targetClipId: follower.id, cueId: 'second', offsetTicks: 3 };
  const scene = clip('画面', 100, primitive);
  const payload = scene.takes[0]?.payload;
  if (payload?.kind !== 'primitive_scene') throw Error('缺少测试原语');
  payload.actions.push({
    id: '动作',
    kind: 'highlight',
    targetId: 'eq',
    durationTicks: 5,
    timing: { anchor: elementAnchor },
    params: {},
  });
  scene.effects.push({
    id: '特效',
    kind: 'gain',
    targetElementId: 'eq',
    gainDb: -1,
    range: { startTick: 1, endTick: 6 },
    anchor: elementAnchor,
  });
  return work(track('主', 'main', clip('前段'), voice), track('叠', 'overlay', follower, scene));
}

it.each([
  { type: 'move_clip', clipId: '声', trackId: '主', startTick: 101 },
  { type: 'remove_clip', clipId: '前段' },
  { type: 'trim_clip', clipId: '声', range: { startTick: 131, endTick: 200 } },
  { type: 'switch_take', clipId: '声', takeId: '空' },
] satisfies ProposedCommand[])(
  '上游 $type 的移动或失联影响整段、元素及其挂靠，按位置去重',
  (cmd) => {
    let doc = executeWorkCommand(anchoredWork(), { type: 'lock_clip', clipId: '跟随' });
    for (const elementId of ['eq', '动作', '特效', '无关'])
      doc = executeWorkCommand(doc, { type: 'lock_clip', clipId: '画面', elementId });
    const proposal = EditProposalSchema.parse({ summary: '调整旁白', commands: [cmd] });
    expect(evaluateProposalLocks(doc, proposal)).toEqual([
      { commandIndex: 0, clipId: '跟随' },
      ...['eq', '动作', '特效'].map((elementId) => ({
        commandIndex: 0,
        clipId: '画面',
        elementId,
      })),
    ]);
    expect(() => executeWorkCommand(doc, cmd)).toThrow(/定稿/);
    expect(createModificationCard(doc, '改', proposal).status).toBe('blocked_by_lock');
    const same = executeWorkCommand(doc, {
      type: 'move_clip',
      clipId: '声',
      startTick: 100,
      trackId: '主',
    });
    expect(same).toEqual(doc);
  },
);

it('调节上游入点或审卡中途锁定动作，立即复核级联影响', () => {
  const base = anchoredWork();
  const locked = executeWorkCommand(base, { type: 'lock_clip', clipId: '画面', elementId: '动作' });
  const proposal = EditProposalSchema.parse({
    summary: '入点',
    commands: [{ type: 'move_clip', clipId: '声', trackId: '主', startTick: 100 }],
    tunableParams: [
      {
        kind: 'slider',
        id: '入点',
        label: '入点',
        commandIndex: 0,
        fieldPath: ['startTick'],
        value: 100,
        min: 90,
        max: 110,
        step: 1,
      },
    ],
  });
  const original = createModificationCard(locked, '改', proposal);
  expect(original.status).toBe('pending');
  expect(tuneModificationCard(locked, original, '入点', 102).status).toBe('blocked_by_lock');
  const pending = tuneModificationCard(base, original, '入点', 102);
  expect(reconcilePendingCards(locked, [pending])[0]?.status).toBe('blocked_by_lock');
  const wholeScene = executeWorkCommand(base, { type: 'lock_clip', clipId: '画面' });
  expect(evaluateProposalLocks(wholeScene, pending)).toEqual([{ commandIndex: 0, clipId: '画面' }]);
  const both = executeWorkCommand(wholeScene, {
    type: 'lock_clip',
    clipId: '画面',
    elementId: '动作',
  });
  expect(evaluateProposalLocks(both, pending)).toEqual([
    { commandIndex: 0, clipId: '画面' },
    { commandIndex: 0, clipId: '画面', elementId: '动作' },
  ]);
});

it('跨轨移动清理片段两端的转场并核查对端锁，同轨移动保留转场', () => {
  const doc = work(
    track('m', 'main', clip('a'), clip('b', 100), clip('c', 200), clip('d', 300)),
    track('o', 'overlay'),
  );
  doc.transitions = (
    [
      ['a', 'b'],
      ['b', 'c'],
      ['c', 'd'],
    ] as const
  ).map(([from, to]) => ({
    id: from + '-' + to,
    fromClipId: from,
    toClipId: to,
    durationTicks: 10,
    kind: 'fade',
  }));
  const move = { type: 'move_clip', clipId: 'b', trackId: 'o', startTick: 100 } as const;
  const locked = executeWorkCommand(doc, { type: 'lock_clip', clipId: 'a' });
  expect(() => executeWorkCommand(locked, move)).toThrow(/定稿/);
  expect(executeWorkCommand(locked, { ...move, trackId: 'm' }).transitions).toEqual(
    doc.transitions,
  );
  expect(executeWorkCommand(doc, move).transitions.map((t) => t.id)).toEqual(['c-d']);
});
