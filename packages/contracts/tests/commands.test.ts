import { expect, it } from 'vitest';
import {
  EditProposalSchema,
  formatShortCardId,
  ModificationCardSchema,
  ProposedCommandSchema,
  TunableParamSchema,
  WorkCommandSchema,
} from '../src/index.js';
import { asset, card, clip, move, staged } from './fixtures.js';

const target = { clipId: 'intro' };
const effect = { kind: 'gain', id: 'mute', range: { startTick: 0, endTick: 600 }, gainDb: -4 };
const transition = {
  id: 'fade',
  kind: 'fade',
  fromClipId: 'intro',
  toClipId: 'outro',
  durationTicks: 60,
};
const annotation = { id: 'note', atTick: 300, text: '确认', status: 'open' };
const stagedTake = { id: 'b', label: '候选', payload: staged };
it('读入旧改字卡时沿用卡内旧稿，重新序列化只保留 baseText', () => {
  const old = ModificationCardSchema.parse({
    cardId: 'correct',
    status: 'pending',
    summary: '改词',
    commands: [{ type: 'edit_take', clipId: 'intro', takeId: 'a', text: '甲丙' }],
    commandContext: [{ commandIndex: 0, text: '甲乙', secondaryText: 'AB' }],
  });
  expect(old.commandContext).toEqual([{ commandIndex: 0, baseText: '甲乙', secondaryText: 'AB' }]);
  expect(ModificationCardSchema.parse(old)).toEqual(old);
});

it('仅宿主撤销卡能留空编辑命令，导演不能伪造撤销或混入其他命令', () => {
  const undo = {
    summary: '撤销片头',
    cardId: 'undo',
    status: 'pending',
    undoOfCardId: 'original',
    commands: [],
  };
  expect(ModificationCardSchema.safeParse(undo).success).toBe(true);
  expect(ModificationCardSchema.safeParse({ ...undo, undoOfCardId: undefined }).success).toBe(
    false,
  );
  expect(ModificationCardSchema.safeParse({ ...undo, commands: [move] }).success).toBe(false);
  expect(
    EditProposalSchema.safeParse({ summary: '伪造', undoOfCardId: 'original', commands: [move] })
      .success,
  ).toBe(false);
});
it.each([
  { type: 'add_clip', trackId: 'voice', clip },
  { type: 'remove_clip', ...target },
  move,
  { type: 'trim_clip', ...target, range: { startTick: 300, endTick: 5000 } },
  { type: 'split_clip', ...target, atTick: 200, newClipId: 'tail' },
  { type: 'set_aspect_ratio', aspectRatio: '9:16' },
  { type: 'add_take', ...target, take: stagedTake },
  { type: 'switch_take', ...target, takeId: 'b' },
  { type: 'remove_take', ...target, takeId: 'b' },
  { type: 'set_anchor', ...target, anchor: null },
  {
    type: 'set_transform',
    ...target,
    aspectRatio: '9:16',
    transform: {
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      rotationDegrees: 0,
      opacity: 1,
      blendMode: 'normal',
      fit: 'cover',
    },
  },
  { type: 'add_effect', ...target, effect },
  { type: 'update_effect', ...target, effect },
  { type: 'remove_effect', ...target, effectId: 'mute' },
  { type: 'add_transition', transition },
  { type: 'update_transition', transition },
  { type: 'remove_transition', transitionId: 'fade' },
  {
    type: 'update_primitive',
    ...target,
    takeId: 'b',
    object: { id: 'f', morphId: 'shared-formula', kind: 'math_formula', latex: '2x' },
  },
  { type: 'add_annotation', annotation },
  { type: 'update_annotation', annotation },
  { type: 'lock_clip', ...target },
  { type: 'unlock_clip', ...target, elementId: 'f' },
  { type: 'register_asset', asset },
  { type: 'update_asset', asset },
  {
    type: 'set_provenance',
    ...target,
    provenance: { id: 'src', source: { kind: 'asset', assetId: 'voice' }, licenseStatus: 'owned' },
  },
])('按命令类型解析 $type', (command) =>
  expect(WorkCommandSchema.parse(command).type).toBe(command.type),
);

it.each(['pending', 'blocked_by_lock', 'accepted', 'rejected'])('修改卡支持审阅状态 %s', (status) =>
  expect(ModificationCardSchema.parse({ ...card, status }).status).toBe(status),
);
it('修改卡支持已被取代与已撤回终态并校验必填元信息及短 ID 格式', () => {
  expect(formatShortCardId('84152d98-1234-4567-89ab-cdef01234567')).toBe('#84152d98');
  expect(formatShortCardId('card-1')).toBe('#card-1');

  const superseded = ModificationCardSchema.parse({
    ...card,
    cardId: '84152d98-1234-4567-89ab-cdef01234567',
    status: 'superseded',
    supersededByCardId: 'b84caf67-1234-4567-89ab-cdef01234567',
  });
  expect(superseded.status).toBe('superseded');
  expect(superseded.supersededByCardId).toBe('b84caf67-1234-4567-89ab-cdef01234567');
  expect(ModificationCardSchema.safeParse({ ...card, status: 'superseded' }).success).toBe(false);
  expect(
    ModificationCardSchema.safeParse({
      ...card,
      status: 'superseded',
      supersededByCardId: card.cardId,
    }).success,
  ).toBe(false);

  const withdrawn = ModificationCardSchema.parse({
    ...card,
    status: 'withdrawn',
    withdrawnReason: '画面构图重叠，已作废',
  });
  expect(withdrawn.status).toBe('withdrawn');
  expect(withdrawn.withdrawnReason).toBe('画面构图重叠，已作废');
  expect(ModificationCardSchema.safeParse({ ...card, status: 'withdrawn' }).success).toBe(false);
  expect(
    ModificationCardSchema.safeParse({ ...card, status: 'withdrawn', withdrawnReason: '   ' })
      .success,
  ).toBe(false);
});
it('滑块、枚举与开关绑定到实际命令字段', () => {
  const base = { id: 'p', label: '试听', commandIndex: 0 };
  const param = { ...base, kind: 'toggle', fieldPath: ['effect', 'showClicks'], value: true };
  const mode = {
    ...base,
    id: 'kind',
    kind: 'enum',
    fieldPath: ['effect', 'kind'],
    options: ['cursor'],
    value: 'cursor',
  };
  const command = {
    type: 'add_effect',
    ...target,
    effect: {
      kind: 'cursor',
      id: 'cursor',
      range: { startTick: 0, endTick: 20 },
      smoothing: 0.5,
      showClicks: true,
    },
  };
  expect(
    ModificationCardSchema.parse({ ...card, commands: [command], tunableParams: [param, mode] })
      .tunableParams,
  ).toHaveLength(2);
  expect(TunableParamSchema.safeParse({ ...mode, value: 'other' }).success).toBe(false);
  for (const patch of [
    { value: 1000 },
    { value: 400 },
    { commandIndex: 1 },
    { fieldPath: ['missing'] },
    { fieldPath: ['__proto__'] },
  ]) {
    expect(
      ModificationCardSchema.safeParse({
        ...card,
        tunableParams: [{ ...card.tunableParams[0], ...patch }],
      }).success,
    ).toBe(false);
  }
});
it('暂存清单和提案命令必须一一对应', () => {
  const proposal = {
    summary: '加入备选',
    commands: [{ type: 'add_take', ...target, take: stagedTake }],
    stagingScenePaths: [staged.path],
  };
  expect(EditProposalSchema.parse(proposal).commands).toHaveLength(1);
  for (const paths of [
    [],
    [staged.path, staged.path],
    ['scenes/.staging/unrelated.tsx'],
    ['scenes/chosen.tsx'],
  ]) {
    expect(EditProposalSchema.safeParse({ ...proposal, stagingScenePaths: paths }).success).toBe(
      false,
    );
  }
  expect(EditProposalSchema.safeParse({ ...proposal, status: 'accepted' }).success).toBe(false);
  expect(ModificationCardSchema.safeParse({ ...card, commands: [] }).success).toBe(false);
});
it('明确区分创作者命令与智能体提案', () => {
  for (const command of [
    { type: 'unlock_clip', ...target },
    { type: 'update_asset', asset },
  ]) {
    expect(WorkCommandSchema.safeParse(command).success).toBe(true);
    expect(ProposedCommandSchema.safeParse(command).success).toBe(false);
    expect(
      ModificationCardSchema.safeParse({ ...card, commands: [command], tunableParams: [] }).success,
    ).toBe(false);
  }
  expect(WorkCommandSchema.safeParse({ ...move, arbitrary: true }).success).toBe(false);
});

it.each([
  { locked: true, elementIds: [] },
  { locked: false, elementIds: ['code'] },
])('智能体新增片段时不能预设置定稿锁 %o', (locks) => {
  const command = { type: 'add_clip', trackId: 'voice', clip: { ...clip, locks } };
  expect(WorkCommandSchema.safeParse(command).success).toBe(true);
  expect(ProposedCommandSchema.safeParse(command).success).toBe(false);
  expect(EditProposalSchema.safeParse({ summary: '新增', commands: [command] }).success).toBe(
    false,
  );
});
