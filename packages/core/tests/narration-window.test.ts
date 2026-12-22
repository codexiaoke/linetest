import { EditProposalSchema, type NarrationPayload, type WorkDocument } from '@linetest/contracts';
import { expect, it } from 'vitest';
import {
  createModificationCard,
  executeWorkCommand,
  previewModificationCard,
  resolveTimeline,
  WorkHistoryEngine,
} from '../src/index.js';
import { asset, clip, getClip, narration, track, work } from './fixtures.js';

const split = (atTick: number, clipId = 'v', newClipId = 'right') =>
  ({ type: 'split_clip', clipId, newClipId, atTick }) as const;

function payloads(doc: WorkDocument, take = 'a'): NarrationPayload[] {
  return (doc.tracks[0]?.clips ?? []).map((item) => {
    const payload = item.takes.find(({ id }) => id === take)?.payload;
    if (payload?.kind !== 'narration') throw new Error('缺少旁白');
    return payload;
  });
}

function recorded(payload: NarrationPayload) {
  const doc = work(track('voice', 'voice'));
  doc.tracks[0]?.clips.push(clip('v', 0, { ...payload, assetId: asset.id }));
  doc.assets.push({ ...asset, kind: 'audio', durationTicks: 100 });
  return doc;
}

it('同卡连续四次切分全部候选，正文、独立标点词与录音一一对应，撤销重做不丢数据', () => {
  const lines = ['压平。', '等一等，', '再等一等。', '带上这一杯，', '出发吧。'];
  const doc = recorded({
    kind: 'narration',
    text: lines.join(''),
    words: lines.flatMap((text, i) => [
      { id: 'w' + i, text: text.slice(0, -1), startTick: 20 * i, endTick: 20 * i + 18 },
      { id: 'p' + i, text: text.slice(-1), startTick: 20 * i + 18, endTick: 20 * i + 20 },
    ]),
  });
  getClip(doc, 'v').takes.push({
    id: 'b',
    label: '备选',
    payload: {
      kind: 'narration',
      text: '甲，乙，丙，丁，戊。',
      words: [...'甲乙丙丁戊'].map((text, i) => ({
        id: 'b' + i,
        text,
        startTick: 20 * i,
        endTick: 20 * i + 19,
      })),
    },
  });
  const commands = [1, 2, 3, 4].map((i) => split(i * 20, i === 1 ? 'v' : 'v' + (i - 1), 'v' + i));
  const card = createModificationCard(
    doc,
    'split',
    EditProposalSchema.parse({ summary: '分句', commands }),
  );
  const history = new WorkHistoryEngine(doc).acceptCard(card);
  const result = history.baseWork;
  expect(previewModificationCard(doc, card).work).toEqual(result);
  expect(payloads(result).map((p) => p.text)).toEqual(lines);
  expect(payloads(result).map((p) => p.words.map((w) => w.text).join(''))).toEqual(lines);
  expect(payloads(result).every((p) => p.assetId === asset.id)).toBe(true);
  expect(payloads(result, 'b').map((p) => p.text)).toEqual([
    '甲，',
    '乙，',
    '丙，',
    '丁，',
    '戊。',
  ]);
  expect(history.undo().baseWork).toEqual(doc);
  expect(history.undo().redo().baseWork).toEqual(result);
});

it('保留空格和重复词，标点归前词，跨切点高亮各自闭合，副文编辑不清除录音', () => {
  const doc = recorded({
    ...narration,
    text: ' **甲，甲**！ ',
    secondaryText: '**One, two**!',
    highlights: ['甲', '甲，甲', '乙'],
    words: narration.words.map((w) => ({ ...w, text: '甲' })),
  });
  const result = executeWorkCommand(doc, split(50));
  expect(payloads(result)).toMatchObject([
    { text: ' **甲，**', secondaryText: '**One,** ', highlights: ['甲'] },
    { text: '**甲**！ ', secondaryText: '**two**!', highlights: ['甲'] },
  ]);
  const updated = executeWorkCommand(result, {
    type: 'edit_take',
    clipId: 'right',
    takeId: 'a',
    text: '**甲**！',
    secondaryText: 'Second',
  });
  expect(payloads(updated)[1]).toMatchObject({ assetId: asset.id, words: [{ id: 'second' }] });
});

it.each([14, 20, 26])(
  '切在词中 %i 时只给占比大的一侧，平分保留左侧；词锚和定稿检查跟随同一侧',
  (at) => {
    const doc = recorded({ ...narration, text: '甲，乙！', secondaryText: 'First. Second.' });
    const overlay = clip('label');
    overlay.anchor = { targetClipId: 'v', cueId: 'first', offsetTicks: 2 };
    doc.tracks.push(track('over', 'overlay', overlay));
    const result = executeWorkCommand(doc, split(at));
    const right = at < 20;
    expect(payloads(result).map((p) => p.text)).toEqual(
      right ? ['', '甲，乙！'] : ['甲，', '乙！'],
    );
    expect(payloads(result).map((p) => p.secondaryText ?? '')).toEqual(
      right ? ['', 'First. Second.'] : ['First. ', 'Second.'],
    );
    expect(payloads(result).map((p) => p.words.map((w) => w.id))).toEqual(
      right ? [[], ['first', 'second']] : [['first'], ['second']],
    );
    expect(getClip(result, 'label').anchor?.targetClipId).toBe(right ? 'right' : 'v');
    expect(resolveTimeline(result).unresolved).toEqual([]);
    const locked = executeWorkCommand(doc, { type: 'lock_clip', clipId: 'label' });
    const card = createModificationCard(
      locked,
      'split',
      EditProposalSchema.parse({ summary: '分词', commands: [split(at)] }),
    );
    expect(card.status).toBe(right ? 'blocked_by_lock' : 'pending');
  },
);

it('裁掉两端静音原样保留正文，删除词后拉回录音不补词或字幕', () => {
  const original = {
    ...narration,
    text: '  甲。\r\n**乙**！ ',
    secondaryText: ' One. Two! ',
    highlights: ['甲', '乙'],
  };
  const trim = (doc: WorkDocument, startTick: number, endTick: number) =>
    executeWorkCommand(doc, { type: 'trim_clip', clipId: 'v', range: { startTick, endTick } });
  const doc = recorded(original);
  expect(payloads(trim(doc, 5, 75))[0]?.text).toBe(original.text);
  expect(payloads(trim(doc, 5, 75))[0]?.secondaryText).toBe(original.secondaryText);
  const cropped = trim(doc, 40, 80);
  expect(payloads(cropped)[0]).toMatchObject({
    text: '**乙**！ ',
    words: [{ id: 'second' }],
    highlights: ['乙'],
  });
  const extended = trim(cropped, 0, 100);
  expect(payloads(extended)[0]).toMatchObject({
    text: '**乙**！ ',
    words: [narration.words[1]],
    sourceRange: { startTick: 0, endTick: 100 },
  });
});

it.each([
  ['第一句，第二句。', 50, '第一句，'],
  ['Hello   world!', 46, 'Hello   '],
  ['再喝 **coffee now**。', 60, '再喝 **coffee** '],
  ['🍎🍐', 50, '🍎'],
])('无词旁白 %s 按可见字数靠近标点或词界，不截断英文和代理对', (text, at, left) => {
  const doc = recorded({ kind: 'narration', text, words: [] });
  const parts = payloads(executeWorkCommand(doc, split(at))).map((p) => p.text);
  expect(parts[0]).toBe(left);
  expect(parts.join('').replaceAll('**', '')).toBe(text.replaceAll('**', ''));
});

it('切分保留的分隔空格不触发原文重交的重配警告，旧改词卡失效', () => {
  const doc = recorded({ ...narration, text: '甲。 乙。' });
  const proposal = EditProposalSchema.parse({
    summary: '改词',
    commands: [{ type: 'edit_take', clipId: 'v', takeId: 'a', text: '甲。' }],
  });
  const old = createModificationCard(doc, 'before', proposal);
  const result = executeWorkCommand(doc, split(40));
  expect(() => previewModificationCard(result, old)).toThrow(/改过/);
  const next = createModificationCard(result, 'after', proposal);
  expect(next.commandContext?.[0]?.audioWarning).toBeUndefined();
  expect(previewModificationCard(result, next).work).toEqual(result);
});

it('旧旁白仅有副文，切分时仍保留全部副文', () => {
  const doc = recorded({ kind: 'narration', text: '', secondaryText: 'Hello, world!', words: [] });
  const parts = payloads(executeWorkCommand(doc, split(50)));
  expect(parts.map((p) => p.secondaryText)).toEqual(['Hello, ', 'world!']);
});

it('切在独立句号之前时，句号不在后一段开头重复，且未占到时间的标点不生成零长词', () => {
  const doc = recorded({
    ...narration,
    text: '甲。乙。',
    words: [
      { id: 'a', text: '甲', startTick: 0, endTick: 40 },
      { id: 'p', text: '。', startTick: 40, endTick: 45 },
      { id: 'b', text: '乙', startTick: 45, endTick: 95 },
    ],
  });
  const parts = payloads(executeWorkCommand(doc, split(40)));
  expect(parts.map((p) => p.text)).toEqual(['甲。', '乙。']);
  expect(parts.map((p) => p.words.map((w) => w.id))).toEqual([['a'], ['b']]);
});

it('显式挂靠的孤立标点转为右段具名节点，原时刻、定稿保护和整步撤销不变', () => {
  const doc = recorded({
    ...narration,
    text: '甲。乙',
    words: [
      { id: 'a', text: '甲', startTick: 0, endTick: 38 },
      { id: 'period', text: '。', startTick: 42, endTick: 46 },
      { id: 'b', text: '乙', startTick: 50, endTick: 98 },
    ],
  });
  expect(getClip(executeWorkCommand(doc, split(40)), 'right').cues).toEqual([]);
  const label = clip('label');
  label.anchor = { targetClipId: 'v', cueId: 'period', offsetTicks: 5 };
  doc.tracks.push(track('overlay', 'overlay', label));
  const start = (w: WorkDocument) =>
    resolveTimeline(w).clips.find((c) => c.clipId === 'label')?.range.startTick;
  const history = new WorkHistoryEngine(doc).execute(split(40));
  const result = history.baseWork;
  expect(getClip(result, 'right').cues).toEqual([{ id: 'period', label: '标点「。」', atTick: 2 }]);
  expect(getClip(result, 'label').anchor?.targetClipId).toBe('right');
  expect(start(result)).toBe(start(doc));
  expect(resolveTimeline(result).unresolved).toEqual([]);
  expect(history.undo().baseWork).toEqual(doc);
  const locked = executeWorkCommand(doc, { type: 'lock_clip', clipId: 'label' });
  expect(() => executeWorkCommand(locked, split(40))).toThrow(/定稿/);
  getClip(doc, 'v').takes.push({
    id: 'other',
    label: '备选',
    payload: { ...narration, words: [{ id: 'period', text: '乙', startTick: 60, endTick: 75 }] },
  });
  expect(() => executeWorkCommand(doc, split(40))).toThrow(/标点/);
});
