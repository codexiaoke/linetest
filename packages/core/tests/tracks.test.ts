import { expect, it } from 'vitest';
import { executeWorkCommand } from '../src/index.js';
import { clip, track, work } from './fixtures.js';

it('可自由新增轨道并按指定位置插入，且只允许删除非唯一主画的空轨道', () => {
  const doc = work(track('main', 'main', clip('c1')));
  const added = executeWorkCommand(doc, {
    type: 'add_track',
    track: { id: 'overlay-2', kind: 'overlay', title: '叠加 2' },
    index: 0,
  });
  expect(added.tracks.map((t) => t.id)).toEqual(['overlay-2', 'main']);

  expect(() =>
    executeWorkCommand(added, {
      type: 'add_track',
      track: { id: 'overlay-2', kind: 'overlay', title: '重复' },
    }),
  ).toThrow(/已存在/);

  expect(() => executeWorkCommand(added, { type: 'remove_track', trackId: 'main' })).toThrow(
    /空轨道/,
  );

  const removed = executeWorkCommand(added, { type: 'remove_track', trackId: 'overlay-2' });
  expect(removed.tracks.map((t) => t.id)).toEqual(['main']);

  const emptyMain = work(track('main', 'main'));
  expect(() => executeWorkCommand(emptyMain, { type: 'remove_track', trackId: 'main' })).toThrow(
    /主画轨/,
  );
});
