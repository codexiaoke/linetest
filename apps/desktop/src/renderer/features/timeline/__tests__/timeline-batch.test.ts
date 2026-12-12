import { describe, expect, it } from 'vitest';
import { buildElementClip } from '../../../shared/model';
import { fixture } from '../../../shared/testing';
import { buildBatchLockCommands, rangeSelectClipIds } from '../timeline-batch';

function multiClipView() {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error('缺少作品');
  const first = view.work.tracks[0]?.clips[0];
  if (!first) throw Error('缺少首片段');
  const second = buildElementClip('terminal_box', 240000, 'second');
  const note = buildElementClip('callout_card', 60000, 'overlay-1');
  const tracks = view.work.tracks.map((t) =>
    t.id === 'main'
      ? { ...t, clips: [first, second] }
      : t.id === 'overlay'
        ? { ...t, clips: [note] }
        : t,
  );
  const clips = [
    { clipId: first.id, trackId: 'main', range: first.range, startFrame: 0, endFrame: 96 },
    { clipId: second.id, trackId: 'main', range: second.range, startFrame: 96, endFrame: 192 },
    { clipId: note.id, trackId: 'overlay', range: note.range, startFrame: 24, endFrame: 120 },
  ];
  return { ...view, work: { ...view.work, tracks }, timeline: { clips, unresolved: [] } };
}

describe('多选批量编辑引擎', () => {
  it('支持批量锁与范围连选', () => {
    const view = multiClipView();
    const locks = buildBatchLockCommands(view, new Set(['intro', 'second']), true);
    expect(locks).toEqual([
      { type: 'lock_clip', clipId: 'intro' },
      { type: 'lock_clip', clipId: 'second' },
    ]);
    expect(rangeSelectClipIds(view.work.tracks, view, 'intro', 'overlay-1')).toEqual([
      'intro',
      'second',
      'overlay-1',
    ]);
  });
});
