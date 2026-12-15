import { describe, expect, it } from 'vitest';
import { buildElementClip } from '../../../shared/model';
import { fixture } from '../../../shared/testing';
import {
  buildBatchDeleteCommands,
  buildBatchLockCommands,
  buildBatchMoveCommands,
  buildPasteCommands,
  copySelection,
  rangeSelectClipIds,
} from '../timeline-batch';
import { detachAnchor, gestureCommand, splitAt } from '../timeline-snap';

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

  it('复制粘贴保留相对时序、清除定稿锁并自动避让重叠', () => {
    const view = multiClipView();
    const copied = copySelection(view, new Set(['intro', 'overlay-1']));
    expect(copied.map((c) => [c.clip.id, c.offsetTicks])).toEqual([
      ['intro', 0],
      ['overlay-1', 60000],
    ]);
    let seq = 0;
    const { commands, createdIds } = buildPasteCommands(view, copied, 480000, () => `id-${++seq}`);
    expect(createdIds).toHaveLength(2);
    expect(commands).toHaveLength(2);
    expect(commands[0]).toMatchObject({
      type: 'add_clip',
      trackId: 'main',
      clip: {
        range: { startTick: 480000, endTick: 720000 },
        locks: { locked: false, elementIds: [] },
      },
    });
    expect(commands[1]).toMatchObject({
      type: 'add_clip',
      trackId: 'overlay',
      clip: { range: { startTick: 540000, endTick: 780000 } },
    });
  });

  it('批量移动与删除跳过定稿锁定片段，并按从后往前顺序删除', () => {
    const base = multiClipView();
    const view = {
      ...base,
      work: {
        ...base.work,
        tracks: base.work.tracks.map((t) =>
          t.id === 'main'
            ? {
                ...t,
                clips: t.clips.map((c) =>
                  c.id === 'intro' ? { ...c, locks: { locked: true, elementIds: [] } } : c,
                ),
              }
            : t,
        ),
      },
    };
    const moves = buildBatchMoveCommands(view, new Set(['intro', 'second', 'overlay-1']), 60000);
    expect(moves).toEqual([
      { type: 'move_clip', clipId: 'second', trackId: 'main', startTick: 300000 },
      { type: 'move_clip', clipId: 'overlay-1', trackId: 'overlay', startTick: 120000 },
    ]);
    const deletes = buildBatchDeleteCommands(view, new Set(['intro', 'second', 'overlay-1']));
    expect(deletes).toEqual([
      { type: 'remove_clip', clipId: 'second' },
      { type: 'remove_clip', clipId: 'overlay-1' },
    ]);
  });

  it('拖动吸附、左右裁切防重叠、切分与解除挂靠生成正确命令', () => {
    const timing = {
      clipId: 'c1',
      trackId: 'main',
      range: { startTick: 120000, endTick: 240000 },
      startFrame: 48,
      endFrame: 96,
    };
    expect(
      gestureCommand({
        mode: 'move',
        timing,
        deltaTicks: 58000,
        targets: [180000],
        tolerance: 5000,
        trackId: 'main',
        occupiedRanges: [],
      }),
    ).toEqual({
      type: 'move_clip',
      clipId: 'c1',
      trackId: 'main',
      startTick: 180000,
    });
    expect(
      gestureCommand({
        mode: 'right',
        timing,
        deltaTicks: -60000,
        targets: [180000],
        tolerance: 5000,
        trackId: 'main',
        occupiedRanges: [{ startTick: 300000, endTick: 420000 }],
      }),
    ).toEqual({
      type: 'trim_clip',
      clipId: 'c1',
      range: { startTick: 120000, endTick: 180000 },
    });
    expect(splitAt('c1', 180000, 'c2')).toEqual({
      type: 'command',
      command: { type: 'split_clip', clipId: 'c1', atTick: 180000, newClipId: 'c2' },
    });
    expect(detachAnchor('c1')).toEqual({
      type: 'command',
      command: { type: 'set_anchor', clipId: 'c1', anchor: null },
    });
  });
});
