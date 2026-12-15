import { describe, expect, it } from 'vitest';
import { fixture } from '../../testing';
import {
  clampTrimRange,
  findTrackOverlaps,
  planClipInsertion,
  rangesOverlap,
  resolveNonOverlappingStart,
} from '../track-placement';

describe('同轨防重叠与自动扩轨算法', () => {
  it('边缘紧贴不算重叠，真实交叉才算重叠', () => {
    expect(
      rangesOverlap({ startTick: 0, endTick: 60000 }, { startTick: 60000, endTick: 120000 }),
    ).toBe(false);
    expect(
      rangesOverlap({ startTick: 0, endTick: 60001 }, { startTick: 60000, endTick: 120000 }),
    ).toBe(true);
  });

  it('主画轨碰撞时顺延至最近无重叠空位，非主画轨碰撞时自动开辟新轨道', () => {
    const { view } = fixture('base');
    if (view.status === 'empty') throw Error('缺少作品');
    const existing = view.timeline.clips[0];
    if (!existing) throw Error('缺少测试片段');

    // 主画轨在已有片段区间插入 -> 自动顺延到已有片段末尾
    const mainPlan = planClipInsertion({
      view,
      preferredKind: 'main',
      startTick: existing.range.startTick,
      durationTicks: 60000,
    });
    expect(mainPlan.trackId).toBe(existing.trackId);
    expect(mainPlan.startTick).toBe(existing.range.endTick);
    expect(mainPlan.createTrack).toBeUndefined();

    // 叠加轨有碰撞时自动新建一条叠加轨并精准落在该时刻
    const overlayTrack = view.work.tracks.find((t) => t.kind === 'overlay');
    if (!overlayTrack) throw Error('缺少叠加轨');
    const busyView = {
      ...view,
      timeline: {
        ...view.timeline,
        clips: [
          ...view.timeline.clips,
          {
            clipId: 'busy-overlay',
            trackId: overlayTrack.id,
            range: { startTick: 60000, endTick: 180000 },
            startFrame: 30,
            endFrame: 90,
          },
        ],
      },
    };
    const overlayPlan = planClipInsertion({
      view: busyView,
      preferredKind: 'overlay',
      startTick: 90000,
      durationTicks: 60000,
      preferredTrackId: overlayTrack.id,
      createTrackId: () => 'overlay-auto',
    });
    expect(overlayPlan.trackId).toBe('overlay-auto');
    expect(overlayPlan.startTick).toBe(90000);
    expect(overlayPlan.createTrack).toMatchObject({ id: 'overlay-auto', kind: 'overlay' });
  });

  it('resolveNonOverlappingStart 优先选最近空隙，clampTrimRange 阻止穿透邻居', () => {
    const existing = [
      { startTick: 0, endTick: 60000 },
      { startTick: 120000, endTick: 180000 },
    ];
    expect(resolveNonOverlappingStart(existing, 30000, 60000)).toBe(60000);
    expect(resolveNonOverlappingStart(existing, 150000, 60000)).toBe(180000);

    expect(
      clampTrimRange(
        existing,
        'left',
        { startTick: 120000, endTick: 180000 },
        { startTick: 40000, endTick: 180000 },
      ),
    ).toEqual({ startTick: 60000, endTick: 180000 });

    expect(
      clampTrimRange(
        existing,
        'right',
        { startTick: 0, endTick: 60000 },
        { startTick: 0, endTick: 150000 },
      ),
    ).toEqual({ startTick: 0, endTick: 120000 });
  });

  it('findTrackOverlaps 能准确识别历史重叠片段', () => {
    const { view } = fixture('base');
    if (view.status === 'empty') throw Error('缺少作品');
    const main = view.work.tracks[0];
    if (!main) throw Error('缺少主轨');
    const overlapped = {
      ...view,
      timeline: {
        ...view.timeline,
        clips: [
          {
            clipId: 'a',
            trackId: main.id,
            range: { startTick: 0, endTick: 120000 },
            startFrame: 0,
            endFrame: 60,
          },
          {
            clipId: 'b',
            trackId: main.id,
            range: { startTick: 60000, endTick: 180000 },
            startFrame: 30,
            endFrame: 90,
          },
        ],
      },
    };
    expect(findTrackOverlaps(overlapped).map((o) => o.clipId)).toEqual(['b']);
  });
});
