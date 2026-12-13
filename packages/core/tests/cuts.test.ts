import { expect, it } from 'vitest';
import { EditProposalSchema, WorkDocumentSchema, type WorkCut } from '@linetest/contracts';
import {
  acceptModificationCard,
  createModificationCard,
  cutDuration,
  cutWindows,
  executeWorkCommand,
  previewModificationCard,
  resolveCut,
} from '../src/index.js';
import { clip, track, work } from './fixtures.js';

const source = clip('source');
source.range.endTick = 120 * 60000;
source.locks.locked = true;
const original = work(track('main', 'main', source));
const cut: WorkCut = {
  id: 'short',
  title: '一分钟',
  segments: [
    { startTick: 0, endTick: 20 * 60000 },
    { startTick: 80 * 60000, endTick: 120 * 60000 },
  ],
  aspectRatio: '9:16',
};
const propose = (value: WorkCut) =>
  createModificationCard(
    original,
    'card',
    EditProposalSchema.parse({ summary: '剪辑', commands: [{ type: 'set_cut', cut: value }] }),
  );

it('清单经修改卡投影和接受，完整保留已定稿主片和时间轴', () => {
  const card = propose(cut);
  expect(card.summary).toBe('新建精华版「一分钟」：2 段，共 1:00');
  expect(previewModificationCard(original, card).work.cuts).toEqual([cut]);
  expect(original.cuts).toBeUndefined();
  const accepted = acceptModificationCard(original, card);
  expect(accepted).toEqual({ ...original, cuts: [cut] });
  expect(cutDuration(cut)).toBe(3600000);
  expect(cutWindows(cut).map((s) => s.offsetTick)).toEqual([0, 1200000]);
  const updated = executeWorkCommand(accepted, { type: 'set_cut', cut: { ...cut, title: '短版' } });
  expect(updated.cuts).toEqual([{ ...cut, title: '短版' }]);
  expect(executeWorkCommand(updated, { type: 'remove_cut', cutId: 'short' })).toEqual(original);
  expect(() => executeWorkCommand(original, { type: 'remove_cut', cutId: 'short' })).toThrow();
  expect(() => WorkDocumentSchema.parse({ ...original, cuts: [cut, cut] })).toThrow();
  expect(() => resolveCut({ ...accepted, tracks: [] }, cut.id)).toThrow('超出作品时长');
});
it('区间必须非空、按序、不重叠且在作品内，允许相邻', () => {
  for (const segments of [
    [],
    [{ startTick: -1, endTick: 1 }],
    [{ startTick: 0, endTick: 0 }],
    [{ startTick: 0, endTick: 7200001 }],
    [
      { startTick: 4, endTick: 8 },
      { startTick: 0, endTick: 4 },
    ],
    [
      { startTick: 0, endTick: 5 },
      { startTick: 4, endTick: 7 },
    ],
  ])
    expect(() => propose({ ...cut, segments })).toThrow();
  expect(
    propose({
      ...cut,
      segments: [
        { startTick: 0, endTick: 4 },
        { startTick: 4, endTick: 9 },
      ],
    }).status,
  ).toBe('pending');
});

it('同卡新建或更新的精华版以整卡完成后的时长为限，后续独立缩短仍在使用时校验', () => {
  const base = executeWorkCommand(original, { type: 'unlock_clip', clipId: source.id });
  const shorter = { type: 'trim_clip', clipId: source.id, range: { startTick: 0, endTick: 60000 } };
  const set = { type: 'set_cut', cut };
  const edit = (...commands: unknown[]) => EditProposalSchema.parse({ summary: '剪辑', commands });
  const withCut = acceptModificationCard(base, propose(cut));
  for (const current of [base, withCut]) {
    expect(() => createModificationCard(current, 'bad', edit(set, shorter))).toThrow(
      /一分钟.*超出/,
    );
  }
  const late = acceptModificationCard(
    withCut,
    createModificationCard(withCut, 'ok', edit(shorter)),
  );
  expect(() => resolveCut(late, cut.id)).toThrow(/超出/);
});

it('仅拒绝有输出帧却没有源帧起点的区间，按作品帧率与累积刻度判断', () => {
  const work30 = { ...original, fps: { numerator: 30, denominator: 1 } };
  const tiny = { startTick: 60001, endTick: 61999 };
  const submit = (segments: WorkCut['segments']) =>
    createModificationCard(
      work30,
      'card',
      EditProposalSchema.parse({
        summary: '精华版',
        commands: [{ type: 'set_cut', cut: { ...cut, segments } }],
      }),
    );
  expect(() => submit([tiny])).toThrow(/第 1 段太短.*加长/);
  expect(() => submit([{ startTick: 0, endTick: 2000 }, tiny])).toThrow(/第 2 段太短/);
  expect(submit([{ startTick: 0, endTick: 1 }, tiny]).status).toBe('pending');
  expect(submit([{ ...tiny, endTick: 62001 }]).status).toBe('pending');
});

it('旧清单的字幕和发布章节仍可按刻度读取，视频按实际输出帧率另行判断', () => {
  const legacy = { ...cut, segments: [{ startTick: 60001, endTick: 61999 }] };
  expect(
    resolveCut({ ...original, fps: { numerator: 30, denominator: 1 }, cuts: [legacy] }, legacy.id),
  ).toBe(legacy);
});
