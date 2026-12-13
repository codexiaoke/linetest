import { expect, it } from 'vitest';
import { EditProposalSchema, type ClipPayload } from '@linetest/contracts';
import {
  acceptModificationCard,
  createModificationCard,
  evaluateProposalLocks,
  executeWorkCommand,
  previewModificationCard,
  reconcilePendingCards,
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
