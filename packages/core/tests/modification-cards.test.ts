import { expect, it } from 'vitest';
import { EditProposalSchema, WorkDocumentSchema, type EditProposal } from '@linetest/contracts';
import {
  acceptModificationCard,
  createModificationCard,
  evaluateProposalLocks,
  executeWorkCommand,
  previewModificationCard,
  pendingPlanCards,
  reconcilePendingCards,
  rejectModificationCard,
  supersedeModificationCard,
  tuneModificationCard,
  withdrawModificationCard,
  WorkHistoryEngine,
} from '../src/index.js';
import { clip, getClip, track, work } from './fixtures.js';

const doc = work(track('m', 'main', clip('a'), clip('b', 100), clip('c', 200)));
function move(clipId: string, startTick: number): EditProposal {
  return EditProposalSchema.parse({
    summary: '调整入点',
    commands: [{ type: 'move_clip', clipId, trackId: 'm', startTick }],
    tunableParams: [
      {
        id: 'start',
        label: '入点',
        kind: 'slider',
        commandIndex: 0,
        fieldPath: ['startTick'],
        min: 0,
        max: 900,
        step: 1,
        value: startTick,
      },
    ],
  });
}

it('三张独立卡乱序接受与拒绝；调参仅更新指定卡的投影，接受多命令卡可整体撤销', () => {
  const a = createModificationCard(doc, 'one', move('a', 12));
  const b = createModificationCard(doc, 'two', move('b', 120));
  const c = createModificationCard(doc, 'three', move('c', 240));
  const tuned = tuneModificationCard(doc, a, 'start', 42);
  expect(tuned.tunableParams[0]?.value).toBe(42);
  expect(getClip(previewModificationCard(doc, tuned).work, 'a').range.startTick).toBe(42);
  expect(previewModificationCard(doc, tuned).timeline.clips[0]?.range.startTick).toBe(42);
  expect(getClip(doc, 'a').range.startTick).toBe(0);
  expect(a.tunableParams[0]?.value).toBe(12);
  expect(() => tuneModificationCard(doc, a, 'start', 901)).toThrow();
  const second = acceptModificationCard(doc, c);
  const rejected = rejectModificationCard(b);
  expect(rejected.status).toBe('rejected');
  expect(() => acceptModificationCard(second, rejected)).toThrow();
  const last = acceptModificationCard(second, tuned);
  expect(last.tracks[0]?.clips.map((item) => item.range.startTick)).toEqual([42, 100, 240]);
  const combined = createModificationCard(doc, 'batch', {
    ...move('a', 12),
    commands: [...a.commands, ...b.commands],
  });
  const edited = new WorkHistoryEngine(doc).acceptCard(combined);
  expect(edited.undoStack).toHaveLength(1);
  expect(edited.undo().baseWork).toEqual(doc);
  expect(() => acceptModificationCard(doc, { ...combined, status: 'accepted' })).toThrow();
});

it('复核和调参不能接受已被其他人改写的正文，内核直接试看与接受也校验旧稿', () => {
  const edit = { type: 'edit_take', clipId: 'a', takeId: 'a', text: '甲丙' } as const;
  const proposal = move('b', 120);
  const original = createModificationCard(doc, 'correct', {
    ...proposal,
    commands: [...proposal.commands, edit],
  });
  const changed = executeWorkCommand(doc, { ...edit, text: '甲丁' });
  const [card] = reconcilePendingCards(changed, [original]);
  if (!card) throw Error('缺少改字卡');
  expect(card.commandContext).toEqual([{ commandIndex: 1, baseText: '甲乙' }]);
  const stale = '这段文字在提卡后被改过，请重新制卡';
  expect(() => tuneModificationCard(changed, card, 'start', 130)).toThrow(stale);
  expect(() => previewModificationCard(changed, card)).toThrow(stale);
  expect(() => acceptModificationCard(changed, card)).toThrow(stale);
});

it('非采用候选改字和同名具名节点不会误报失去挂靠，已定稿挂靠仍拦截', () => {
  const line = clip('line');
  const follower = clip('follower');
  follower.anchor = { targetClipId: 'line', cueId: 'second', offsetTicks: 0 };
  const take = line.takes[0];
  if (!take) throw Error('缺少旁白');
  line.takes.push({ ...take, id: 'other' });
  const base = work(track('v', 'voice', line), track('m', 'main', follower));
  const propose = (takeId: string) =>
    createModificationCard(
      base,
      'edit',
      EditProposalSchema.parse({
        summary: '修字',
        commands: [{ type: 'edit_take', clipId: 'line', takeId, text: '甲' }],
      }),
    );
  expect(propose('other').commandContext?.[0]?.anchorWarning).toBeUndefined();
  expect(propose('a').commandContext?.[0]?.anchorWarning).toContain('有 1 个元素');
  getClip(base, 'follower').locks.locked = true;
  expect(propose('a').status).toBe('blocked_by_lock');
  getClip(base, 'line').cues.push({ id: 'second', atTick: 55, label: '节点' });
  expect(propose('a').status).toBe('pending');
  expect(propose('a').commandContext?.[0]?.anchorWarning).toBeUndefined();
});

it('嵌套绑定校验布尔值、枚举和命令本身，拒绝错误绑定及越界值', () => {
  const p = EditProposalSchema.parse({
    summary: '光标',
    commands: [
      {
        type: 'add_effect',
        clipId: 'a',
        effect: {
          id: 'fx',
          kind: 'cursor',
          range: { startTick: 0, endTick: 30 },
          smoothing: 0.5,
          showClicks: true,
        },
      },
    ],
    tunableParams: [
      {
        id: 'show',
        label: '点击',
        kind: 'toggle',
        commandIndex: 0,
        fieldPath: ['effect', 'showClicks'],
        value: true,
      },
      {
        id: 'target',
        label: '目标',
        kind: 'enum',
        commandIndex: 0,
        fieldPath: ['clipId'],
        value: 'a',
        options: ['a', 'b'],
      },
    ],
  });
  const original = createModificationCard(doc, 'fx', p);
  const tuned = tuneModificationCard(
    doc,
    tuneModificationCard(doc, original, 'show', false),
    'target',
    'b',
  );
  expect(getClip(previewModificationCard(doc, tuned).work, 'b').effects[0]).toMatchObject({
    showClicks: false,
  });
  expect(getClip(doc, 'b').effects).toHaveLength(0);
  expect(() => tuneModificationCard(doc, original, 'show', 'false')).toThrow();
  expect(() => tuneModificationCard(doc, original, 'target', 'c')).toThrow();
  expect(() => createModificationCard(doc, 'bad', move('missing', 300))).toThrow();
});

it('暂存候选在投影中可用，接受需完整且合法的正式路径映射', () => {
  const path = 'scenes/.staging/take.tsx';
  const card = createModificationCard(
    doc,
    'stage',
    EditProposalSchema.parse({
      summary: '候选',
      stagingScenePaths: [path],
      commands: [
        {
          type: 'add_take',
          clipId: 'a',
          take: {
            id: 'staged',
            label: '试映',
            payload: { kind: 'custom_scene', path, props: { caption: path } },
          },
        },
        { type: 'switch_take', clipId: 'a', takeId: 'staged' },
      ],
    }),
  );
  const preview = previewModificationCard(doc, card);
  expect(getClip(preview.work, 'a').activeTakeId).toBe('staged');
  expect(WorkDocumentSchema.safeParse(preview.work).success).toBe(false);
  for (const dest of [path, 'scenes/../x.ts', '/tmp/x.ts']) {
    expect(() => acceptModificationCard(doc, card, { [path]: dest })).toThrow();
  }
  expect(() => acceptModificationCard(doc, card)).toThrow();
  const accepted = acceptModificationCard(doc, card, { [path]: 'scenes/take.tsx' });
  expect(getClip(accepted, 'a').takes.at(-1)?.payload).toMatchObject({
    path: 'scenes/take.tsx',
    props: { caption: path },
  });
  expect(getClip(preview.work, 'a').takes.at(-1)?.payload).toMatchObject({ path });
  expect(getClip(doc, 'a').takes).toHaveLength(1);
});

it('中途加锁后旧卡不能接受或试看，解锁恢复且不复活终态卡', () => {
  const proposal = move('a', 60);
  const card = createModificationCard(doc, 'lock', proposal);
  const rejected = rejectModificationCard(createModificationCard(doc, 'no', move('b', 160)));
  const locked = executeWorkCommand(doc, { type: 'lock_clip', clipId: 'a' });
  expect(evaluateProposalLocks(locked, proposal)).toEqual([{ clipId: 'a', commandIndex: 0 }]);
  expect(createModificationCard(locked, 'new', proposal).status).toBe('blocked_by_lock');
  expect(() => acceptModificationCard(locked, card)).toThrow(/定稿/);
  expect(() => previewModificationCard(locked, card)).toThrow(/定稿/);
  const reconciled = reconcilePendingCards(locked, [card, rejected]);
  expect(reconciled.map((c) => c.status)).toEqual(['blocked_by_lock', 'rejected']);
  expect(reconcilePendingCards(doc, reconciled).map((c) => c.status)).toEqual([
    'pending',
    'rejected',
  ]);
});

it('同卡前一条移动改变后继切点时，标红针对锁定叠加层的间接改绑', () => {
  const overlay = clip('label');
  overlay.anchor = { targetClipId: 'a', cueId: 'second', offsetTicks: 0 };
  const original = work(track('m', 'main', clip('a')), track('o', 'overlay', overlay));
  const proposal = EditProposalSchema.parse({
    summary: '移动再切开',
    commands: [
      { type: 'move_clip', clipId: 'a', trackId: 'm', startTick: 100 },
      { type: 'split_clip', clipId: 'a', atTick: 150, newClipId: 'right' },
    ],
  });
  const card = createModificationCard(original, 'split', proposal);
  const locked = executeWorkCommand(original, { type: 'lock_clip', clipId: 'label' });
  expect(evaluateProposalLocks(locked, proposal)).toEqual([
    { commandIndex: 0, clipId: 'label' },
    { commandIndex: 1, clipId: 'label' },
  ]);
  expect(createModificationCard(locked, 'split', proposal).status).toBe('blocked_by_lock');
  expect(reconcilePendingCards(locked, [card])[0]?.status).toBe('blocked_by_lock');
});

it('定稿冲突与失效引用分别处理，有锁也会校验卡内后续命令', () => {
  const locked = executeWorkCommand(doc, { type: 'lock_clip', clipId: 'a' });
  const proposal = EditProposalSchema.parse({
    summary: '两步',
    commands: [
      { type: 'move_clip', clipId: 'a', trackId: 'm', startTick: 10 },
      { type: 'move_clip', clipId: 'missing', trackId: 'm', startTick: 20 },
    ],
  });
  expect(() => createModificationCard(locked, 'invalid', proposal)).toThrow(/找不到片段/);
  expect(getClip(locked, 'a').range.startTick).toBe(0);
});

it('取代与撤回仅令待审卡转为终态，不可再试看、调参、接受或随解锁复活', () => {
  const first = createModificationCard(doc, '84152d98-0000-4000-8000-000000000001', move('a', 60));
  const second = createModificationCard(
    doc,
    'b84caf67-0000-4000-8000-000000000002',
    move('b', 180),
  );
  const superseded = supersedeModificationCard(first, second.cardId);
  expect(superseded.status).toBe('superseded');
  expect(superseded.supersededByCardId).toBe(second.cardId);

  const withdrawn = withdrawModificationCard(second, '  字幕位置重做  ');
  expect(withdrawn.status).toBe('withdrawn');
  expect(withdrawn.withdrawnReason).toBe('字幕位置重做');

  for (const terminal of [superseded, withdrawn]) {
    expect(() => acceptModificationCard(doc, terminal)).toThrow();
    expect(() => previewModificationCard(doc, terminal)).toThrow();
    expect(() => rejectModificationCard(terminal)).toThrow();
    expect(() => supersedeModificationCard(terminal, 'next-card')).toThrow();
    expect(() => withdrawModificationCard(terminal, '重复撤回')).toThrow();
  }
  expect(() => supersedeModificationCard(first, first.cardId)).toThrow(/不能取代自身/);
  expect(() => withdrawModificationCard(first, '   ')).toThrow(/撤回原因不能为空/);

  const locked = executeWorkCommand(doc, { type: 'lock_clip', clipId: 'a' });
  expect(reconcilePendingCards(locked, [superseded, withdrawn]).map((c) => c.status)).toEqual([
    'superseded',
    'withdrawn',
  ]);
  expect(reconcilePendingCards(doc, [superseded, withdrawn]).map((c) => c.status)).toEqual([
    'superseded',
    'withdrawn',
  ]);
  // 作品对象全程未被修改。
  expect(getClip(doc, 'a').range.startTick).toBe(0);
  expect(getClip(doc, 'b').range.startTick).toBe(100);
});

it('方案按位置投影，已取代卡不再执行，散卡看不到尚未接受的片段', () => {
  const first = createModificationCard(
    doc,
    'first',
    EditProposalSchema.parse({
      summary: '加片段',
      commands: [{ type: 'add_clip', trackId: 'm', clip: clip('new', 400) }],
    }),
  );
  const plan = { id: 'plan', title: '初稿', index: 1, dependsOn: [] };
  const base = previewModificationCard(doc, first).work;
  const next = createModificationCard(base, 'next', move('new', 500));
  expect(() => createModificationCard(doc, 'separate', move('new', 500))).toThrow();
  const cards = pendingPlanCards(
    [
      { ...next, plan: { ...plan, index: 2, dependsOn: ['first'] } },
      { ...first, plan, cardId: 'old', status: 'superseded' },
      { ...first, plan },
    ],
    'plan',
  );
  expect(cards.map((c) => c.cardId)).toEqual(['first', 'next']);
  const result = cards.reduce((work, card) => previewModificationCard(work, card).work, doc);
  expect(getClip(result, 'new').range.startTick).toBe(500);
});
