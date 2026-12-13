import { expect, it } from 'vitest';
import { EditProposalSchema, type ClipPayload } from '@linetest/contracts';
import {
  acceptModificationCard,
  createModificationCard,
  evaluateProposalLocks,
  executeWorkCommand,
  previewModificationCard,
  reconcilePendingCards,
  tuneModificationCard,
} from '../src/index.js';
import { clip, track, work, getClip } from './fixtures.js';

const ref = { $var: 'price' };
const set = (value: string | number) =>
  ({ type: 'set_variable', variable: { id: 'price', label: '售价', value } }) as const;
const remove = { type: 'remove_variable', variableId: 'price' } as const;
const tag = clip('尾屏价签', 100, {
  kind: 'custom_scene',
  path: 'scenes/p.ts',
  templateId: 'overlay_price_tag',
  props: { price: ref },
});
const chart: ClipPayload = {
  kind: 'primitive_scene',
  actions: [],
  objects: [
    {
      kind: 'data_chart',
      chartType: 'bar',
      title: '促销',
      id: 'chart',
      items: [{ id: 'p', label: '价格', value: ref }],
    },
    { kind: 'math_formula', id: 'eq', latex: '1+1' },
  ],
};
const add = (item: typeof tag) => ({ type: 'add_clip', trackId: 'main', clip: item }) as const;
const empty = work(track('main', 'main'));
const proposal = (...commands: unknown[]) =>
  EditProposalSchema.parse({ summary: '调价', commands });
const create = createModificationCard(
  empty,
  'init',
  proposal(set(99), add(clip('对比', 0, chart)), add(tag)),
);
const doc = acceptModificationCard(empty, create);

it('同卡创建变量后添加多个引用，单卡投影不改正式作品，删除要等所有引用移除', () => {
  expect(create.commandContext?.[0]?.affectedClips?.map((c) => c.title)).toEqual([
    '对比',
    '尾屏价签',
  ]);
  expect(empty.variables).toBeUndefined();
  const update = createModificationCard(doc, 'change', proposal(set(199)));
  expect(update.summary).toBe('把「售价」改成 199，影响 2 处：对比、尾屏价签');
  const preview = previewModificationCard(doc, update).work;
  expect(preview.variables?.[0]?.value).toBe(199);
  expect(doc.variables?.[0]?.value).toBe(99);
  expect(acceptModificationCard(doc, update)).toEqual(preview);
  expect(preview.tracks).toEqual(doc.tracks);
  expect(() => executeWorkCommand(doc, remove)).toThrow(/对比.*引用.*售价/);
  const unused = executeWorkCommand(empty, set(0));
  expect(executeWorkCommand(unused, remove).variables).toEqual([]);
  expect(() => executeWorkCommand(empty, remove)).toThrow('price');
});

it('模板与原语复用原契约，类型、字数、精度错误给出片段和字段', () => {
  expect(() => createModificationCard(doc, 'bad', proposal(set('未知')))).toThrow(
    /对比.*objects\[0\].items\[0\].value/,
  );
  expect(() => executeWorkCommand(doc, set(1.001))).toThrow(/尾屏价签.*props.price/);
  const promo = clip('片头角标', 0, {
    kind: 'custom_scene',
    templateId: 'overlay_news_bug',
    path: 'scenes/x.ts',
    props: { title: ref },
  });
  const base = executeWorkCommand(executeWorkCommand(empty, set('特价')), add(promo));
  expect(() => executeWorkCommand(base, set('字'.repeat(9)))).toThrow(/片头角标.*props.title/);
  expect(() => executeWorkCommand(empty, add(tag))).toThrow(/尾屏价签.*不存在/);
});

it('整段、原语元素和模板元素定稿均拦截整卡，其他对象的锁不误拦', () => {
  const original = createModificationCard(doc, 'change', proposal(set(199)));
  for (const [clipId, elementId] of [
    ['对比', 'chart'],
    ['尾屏价签', 'overlay_price_tag'],
    ['尾屏价签', undefined],
  ] as const) {
    const locked = executeWorkCommand(doc, { type: 'lock_clip', clipId, elementId });
    const [refreshed] = reconcilePendingCards(locked, [original]);
    expect(refreshed?.summary).toContain(clipId + '（已定稿）');
    if (!refreshed) throw new Error('缺少待审卡');
    expect(reconcilePendingCards(doc, [refreshed])[0]?.summary).toBe(original.summary);
    expect(() => executeWorkCommand(locked, set(199))).toThrow(clipId);
    expect(() => acceptModificationCard(locked, original)).toThrow(clipId);
    const batch = proposal({ type: 'set_aspect_ratio', aspectRatio: '9:16' }, set(199));
    expect(evaluateProposalLocks(locked, batch)).toMatchObject([{ clipId, commandIndex: 1 }]);
    const blocked = createModificationCard(locked, 'locked', batch);
    expect(blocked.status).toBe('blocked_by_lock');
    expect(() => acceptModificationCard(locked, blocked)).toThrow(clipId);
    expect(blocked.commandContext?.[0]?.affectedClips).toContainEqual({
      id: clipId,
      title: clipId,
      locked: true,
    });
    expect(reconcilePendingCards(doc, [blocked])[0]?.status).toBe('pending');
  }
  const other = executeWorkCommand(doc, { type: 'lock_clip', clipId: '对比', elementId: 'eq' });
  expect(executeWorkCommand(other, set(299)).variables?.[0]?.value).toBe(299);
  expect(getClip(doc, '对比').locks.elementIds).toEqual([]);
});

it('元素定稿保护模板的移除、切换和同卡重建，整卡按真实值点名锁定片段', () => {
  const clipId = tag.id;
  const original = tag.takes[0];
  if (!original) throw Error('缺少模板');
  const two = executeWorkCommand(doc, {
    type: 'add_take',
    clipId,
    take: { ...original, id: 'b', payload: chart },
  });
  const locked = executeWorkCommand(two, { type: 'lock_clip', clipId, elementId: 'price' });
  const drop = { type: 'remove_take', clipId, takeId: 'a' } as const;
  const replace = proposal(
    drop,
    set(199),
    { type: 'add_take', clipId, take: original },
    { type: 'switch_take', clipId, takeId: 'a' },
  );
  const blocked = createModificationCard(locked, 'replace', replace);
  expect(blocked.status).toBe('blocked_by_lock');
  expect(() => acceptModificationCard(locked, blocked)).toThrow(clipId);
  expect(() =>
    previewModificationCard(locked, createModificationCard(two, 'old', replace)),
  ).toThrow(clipId);
  expect(() => executeWorkCommand(locked, drop)).toThrow(clipId);
  const inactive = executeWorkCommand(
    executeWorkCommand(two, { type: 'switch_take', clipId, takeId: 'b' }),
    { type: 'lock_clip', clipId, elementId: 'price' },
  );
  expect(() => executeWorkCommand(inactive, drop)).toThrow(clipId);
  const removal = createModificationCard(inactive, 'drop', proposal(drop));
  expect(() => acceptModificationCard(inactive, removal)).toThrow(clipId);
  expect(() => executeWorkCommand(locked, { type: 'switch_take', clipId, takeId: 'b' })).toThrow(
    clipId,
  );
});

it('变量逐命令固定基线，刷新、调参、试看和接受均不能改写或删除同名新数据', () => {
  const before = executeWorkCommand(empty, set(12));
  const rebuild = executeWorkCommand(executeWorkCommand(before, remove), set(30));
  const update = createModificationCard(before, 'update', {
    ...proposal(set(13)),
    tunableParams: [
      {
        id: 'n',
        label: '售价',
        commandIndex: 0,
        fieldPath: ['variable', 'value'],
        kind: 'slider',
        min: 0,
        max: 100,
        step: 1,
        value: 13,
      },
    ],
  });
  const deletion = createModificationCard(before, 'remove', proposal(remove));
  const creation = createModificationCard(empty, 'new', proposal(set(80)));
  for (const card of [update, deletion, creation]) {
    const [refreshed] = reconcilePendingCards(rebuild, [card]);
    if (!refreshed) throw Error('缺少卡');
    expect(() => previewModificationCard(rebuild, refreshed)).toThrow(/变量.*重新制卡/);
    expect(() => acceptModificationCard(rebuild, refreshed)).toThrow(/变量.*重新制卡/);
    expect(refreshed.commandContext?.[0]).toMatchObject({
      baseVariable: card === creation ? null : set(12).variable,
    });
  }
  expect(() => tuneModificationCard(rebuild, update, 'n', 14)).toThrow(/变量.*重新制卡/);
  const multi = createModificationCard(before, 'multi', proposal(set(14), remove, set(20)));
  expect(multi.commandContext).toMatchObject([
    { baseVariable: set(12).variable },
    { baseVariable: set(14).variable },
    { baseVariable: null },
  ]);
  expect(acceptModificationCard(before, multi).variables).toEqual([set(20).variable]);
});
