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
  it('批量移动保持跨轨相对时距并夹紧不早于 0', () => {
    const view = multiClipView();
    // 轻微右移 +30000 时 intro 受未选中的 second(240000..480000) 阻挡保持在 0，overlay-1 正常右移
    const bumped = buildBatchMoveCommands(view, new Set(['intro', 'overlay-1']), 30000);
    expect(bumped).toEqual([
      { type: 'move_clip', clipId: 'overlay-1', trackId: 'overlay', startTick: 90000 },
    ]);
    // 大幅右移 +300000 越过 second 时，自动落到 second 后的 480000
    const jumped = buildBatchMoveCommands(view, new Set(['intro', 'overlay-1']), 300000);
    expect(jumped).toEqual([
      { type: 'move_clip', clipId: 'overlay-1', trackId: 'overlay', startTick: 360000 },
      { type: 'move_clip', clipId: 'intro', trackId: 'main', startTick: 480000 },
    ]);
    // 全部一起移动（含 second）时无碰撞，整组精确平移 +30000
    const allCmds = buildBatchMoveCommands(view, new Set(['intro', 'second', 'overlay-1']), 30000);
    expect(allCmds).toEqual([
      { type: 'move_clip', clipId: 'second', trackId: 'main', startTick: 270000 },
      { type: 'move_clip', clipId: 'overlay-1', trackId: 'overlay', startTick: 90000 },
      { type: 'move_clip', clipId: 'intro', trackId: 'main', startTick: 30000 },
    ]);
  });

  it('复制粘贴保留相对时间差、生成新 ID 并自动防重叠分轨', () => {
    const view = multiClipView();
    const copied = copySelection(view, new Set(['intro', 'overlay-1']));
    expect(copied.map((c) => c.offsetTicks)).toEqual([0, 60000]);
    let seq = 0;
    const { commands, createdIds } = buildPasteCommands(view, copied, 60000, () => 'id-' + ++seq);
    expect(createdIds).toHaveLength(2);
    // overlay-1 粘贴在 120000 与原 overlay-1(60000..300000) 碰撞，自动新增叠加轨
    expect(commands.some((c) => c.type === 'add_track' && c.track.kind === 'overlay')).toBe(true);
    expect(commands.filter((c) => c.type === 'add_clip')).toHaveLength(2);
  });

  it('批量删除按时间逆序移除且跳过已定稿片段，支持批量锁与范围连选', () => {
    const view = multiClipView();
    const del = buildBatchDeleteCommands(view, new Set(['intro', 'second', 'overlay-1']));
    expect(del.map((c) => (c.type === 'remove_clip' ? c.clipId : ''))).toEqual([
      'second',
      'overlay-1',
      'intro',
    ]);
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
