import { expect, it } from 'vitest';
import {
  reconcileCodeLines,
  reconcileNarrationWords,
  reconcileProvenanceChanges,
  resolveTimeline,
} from '../src/index.js';
import { clip, getClip, primitive, track, work } from './fixtures.js';

it('旁白按词 ID 保活，报告失去挂靠的镜头、连带镜头及候选内动作，不清空定稿', () => {
  const voice = clip('voice', 100);
  const follows = clip('follows');
  follows.anchor = { targetClipId: 'voice', cueId: 'first', offsetTicks: 0 };
  const lost = clip('lost');
  lost.locks.locked = true;
  lost.anchor = { targetClipId: 'voice', cueId: 'second', offsetTicks: 0 };
  const child = clip('child', 0, primitive);
  child.anchor = { targetClipId: 'lost', cueId: 'first', offsetTicks: 0 };
  const payload = child.takes[0]?.payload;
  if (payload?.kind !== 'primitive_scene') throw new Error('缺少原语');
  payload.actions.push({
    id: 'hit',
    targetId: 'eq',
    kind: 'highlight',
    timing: { anchor: lost.anchor },
    durationTicks: 10,
    params: {},
  });
  const doc = work(track('v', 'voice', voice), track('o', 'overlay', follows, lost, child));
  const result = reconcileNarrationWords(doc, 'voice', 'a', [
    { id: 'first', text: '甲', startTick: 20, endTick: 40 },
  ]);
  expect(new Set(result.affectedClipIds)).toEqual(new Set(['voice', 'follows', 'lost', 'child']));
  expect(result.unresolvedAnchors.map((a) => [a.clipId, a.elementId])).toEqual([
    ['lost', undefined],
    ['child', undefined],
    ['child', 'hit'],
  ]);
  expect(getClip(result.work, 'lost')).toEqual(getClip(doc, 'lost'));
  expect(
    resolveTimeline(result.work).clips.find((c) => c.clipId === 'follows')?.range.startTick,
  ).toBe(120);
  expect(resolveTimeline(doc).unresolved).toHaveLength(0);
  getClip(doc, 'voice').locks.locked = true;
  const locked = reconcileNarrationWords(doc, 'voice', 'a', []);
  expect(locked.work).toEqual(doc);
  expect(locked.affectedClipIds).toEqual(['voice']);
});

it('源码变更只平移已知行号，重叠或锁定的引用进入复核列表', () => {
  const clips = [1, 5, 10, 20].map((n) => {
    const c = clip(String(n));
    c.provenance.push({
      id: 'src',
      licenseStatus: 'owned',
      source: { kind: 'code', file: 'example.ts', startLine: n, endLine: n + 1 },
    });
    return c;
  });
  const doc = work(track('m', 'main', ...clips));
  getClip(doc, '20').locks.locked = true;
  const result = reconcileCodeLines(doc, {
    file: 'example.ts',
    startLine: 5,
    removedLineCount: 3,
    addedLineCount: 1,
  });
  expect(result.affectedClipIds).toEqual(['5', '20']);
  expect(getClip(result.work, '10').provenance[0]?.source).toMatchObject({
    startLine: 8,
    endLine: 9,
  });
  for (const id of ['1', '5', '20']) expect(getClip(result.work, id)).toEqual(getClip(doc, id));
  expect(getClip(doc, '10').provenance[0]?.source).toMatchObject({ startLine: 10 });
});

it('按指纹标记受影响的定稿镜头以及失锚动作，保留有效挂靠与其他镜头', () => {
  const voice = clip('voice', 100);
  voice.provenance = [
    {
      id: 'script',
      source: { kind: 'code', file: 'script.ts', startLine: 1, endLine: 10 },
      licenseStatus: 'owned',
      contentSha256: 'a'.repeat(64),
    },
    {
      id: 'values',
      source: { kind: 'data', file: 'values.csv', range: 'A1:A5' },
      licenseStatus: 'owned',
      contentSha256: 'b'.repeat(64),
    },
  ];
  voice.locks.locked = true;
  const lost = clip('lost', 0, primitive);
  const used = lost.takes[0]?.payload;
  if (used?.kind !== 'primitive_scene') throw new Error('缺少原语');
  used.actions.push(
    {
      id: 'orphan',
      targetId: 'eq',
      kind: 'highlight',
      timing: { anchor: { targetClipId: voice.id, cueId: 'deleted', offsetTicks: 0 } },
      durationTicks: 10,
      params: {},
    },
    {
      id: 'keep',
      targetId: 'eq',
      kind: 'highlight',
      timing: { anchor: { targetClipId: voice.id, cueId: 'first', offsetTicks: 0 } },
      durationTicks: 10,
      params: {},
    },
  );
  const stable = clip('stable', 200, primitive);
  const doc = work(track('v', 'voice', voice), track('m', 'main', lost, stable));
  const date = '2026-12-08T00:00:00.000Z';
  const report = reconcileProvenanceChanges(
    doc,
    new Map([
      ['script.ts', 'c'.repeat(64)],
      ['values', 'B'.repeat(64)],
    ]),
    date,
  );
  expect(report.affectedClipIds).toEqual(['voice', 'lost']);
  expect(report.warnings).toMatchObject([
    {
      clipId: 'voice',
      reviewFlag: {
        status: 'needs_review',
        provenanceIds: ['script'],
        markedAt: date,
        unanchoredActionIds: [],
      },
    },
    {
      clipId: 'lost',
      reviewFlag: {
        status: 'needs_review',
        provenanceIds: ['script'],
        markedAt: date,
        unanchoredActionIds: ['orphan'],
      },
    },
  ]);
  expect(report.unresolvedAnchors).toMatchObject([
    { clipId: 'lost', takeId: 'a', elementId: 'orphan' },
  ]);
  expect(getClip(report.work, 'voice')).toMatchObject({
    locks: voice.locks,
    takes: voice.takes,
    provenance: voice.provenance,
  });
  expect(getClip(report.work, 'lost').takes).toEqual(lost.takes);
  expect(getClip(report.work, 'stable')).toBe(getClip(doc, 'stable'));
  expect(getClip(doc, 'voice').reviewFlag).toBeUndefined();
});
