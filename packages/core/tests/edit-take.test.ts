import { expect, it } from 'vitest';
import { executeWorkCommand } from '../src/index.js';
import { asset, clip, narration, track, work, getClip } from './fixtures.js';

it('改词仅失效目标候选旧音频和被删词，保留仍匹配的词锚并检查定稿锁', () => {
  const doc = work(track('voice', 'voice', clip('n')));
  doc.assets.push({ ...asset, kind: 'audio' });
  const take = getClip(doc, 'n').takes[0];
  if (!take || narration.kind !== 'narration') throw Error('缺少旁白');
  take.payload = { ...narration, assetId: asset.id };
  const cmd = { type: 'edit_take', clipId: 'n', takeId: 'a', text: '新乙' } as const;
  const changed = executeWorkCommand(doc, cmd);
  expect(getClip(changed, 'n').takes[0]?.payload).toEqual({
    kind: 'narration',
    text: '新乙',
    words: [narration.words[1]],
  });
  expect(getClip(doc, 'n').takes[0]?.payload).toMatchObject({ assetId: asset.id });
  const silent = executeWorkCommand(doc, {
    type: 'edit_take',
    clipId: 'n',
    takeId: 'a',
    text: narration.text,
    clearAudio: true,
  });
  expect(getClip(silent, 'n').takes[0]?.payload).toEqual({
    kind: 'narration',
    text: narration.text,
    words: narration.words,
  });
  const locked = executeWorkCommand(doc, { type: 'lock_clip', clipId: 'n' });
  expect(() => executeWorkCommand(locked, cmd)).toThrow(/定稿/);
});
