import { describe, expect, it } from 'vitest';
import {
  executeWorkCommand,
  frameToTickRange,
  millisecondsToTicks,
  resolveTimeline,
  tickRangeToFrameBounds,
  ticksToMilliseconds,
  tickToFrameFloor,
} from '../src/index.js';
import { clip, track, work } from './fixtures.js';

const fps = { numerator: 24000, denominator: 1001 };
describe('帧和 Tick 的半开区间', () => {
  it('跨越一万帧与安全整数附近时按绝对边界换算', () => {
    for (const index of [0, 1, 2, 9_999, 10_000, 10_001, 3_000_000_000_001]) {
      const range = frameToTickRange(index, fps);
      const exact = (BigInt(index) * 5005n + 1n) / 2n;
      expect(range.startTick).toBe(Number(exact));
      expect(frameToTickRange(index + 1, fps).startTick).toBe(range.endTick);
      expect(tickToFrameFloor(range.startTick, fps)).toBe(index);
      expect(tickToFrameFloor(range.endTick - 1, fps)).toBe(index);
      expect(tickRangeToFrameBounds(range, fps)).toEqual({
        startFrame: index,
        endFrame: index + 1,
      });
    }
  });
  it('相邻片段共用切点帧，两个帧起点之间的短片段可以没有采样帧', () => {
    expect(tickRangeToFrameBounds({ startTick: 2502, endTick: 2503 }, fps)).toEqual({
      startFrame: 1,
      endFrame: 1,
    });
    expect(tickRangeToFrameBounds({ startTick: 2503, endTick: 2504 }, fps)).toEqual({
      startFrame: 1,
      endFrame: 2,
    });
    expect(ticksToMilliseconds(-75)).toBe(-1.25);
    expect(millisecondsToTicks(1.249)).toBe(75);
    expect(() => millisecondsToTicks(Infinity)).toThrow();
    expect(() => frameToTickRange(Number.MAX_SAFE_INTEGER, fps)).toThrow();
  });
});

it('多级锚点使用当前候选词和具名节点，保持时长与原轨道输出顺序', () => {
  const voice = clip('voice', 500);
  const layer = clip('layer', 10);
  layer.cues.push({ id: 'hit', label: '出现', atTick: 7 });
  layer.anchor = { targetClipId: voice.id, cueId: 'second', offsetTicks: -5 };
  const label = clip('label', 20);
  label.anchor = { targetClipId: layer.id, cueId: 'hit', offsetTicks: 3 };
  const doc = work(track('overlay', 'overlay', label, layer), track('narration', 'voice', voice));
  const result = resolveTimeline(doc);
  expect(result.clips.map((c) => c.range)).toEqual([
    { startTick: 560, endTick: 660 },
    { startTick: 550, endTick: 650 },
    voice.range,
  ]);
  expect(result.unresolved).toEqual([]);
  const other = executeWorkCommand(doc, {
    type: 'add_take',
    clipId: 'voice',
    take: { id: 'b', label: '空词表', payload: { kind: 'narration', text: '', words: [] } },
  });
  const missing = resolveTimeline(
    executeWorkCommand(other, { type: 'switch_take', clipId: 'voice', takeId: 'b' }),
  );
  expect(missing.unresolved.map((u) => u.clipId)).toEqual(['label', 'layer']);
  expect(missing.clips.map((c) => c.range)).toEqual([label.range, layer.range, voice.range]);
});

it('目标丢失、缺词、负起点和循环各自保留原范围，深链不会溢出调用栈', () => {
  const clips = Array.from({ length: 12000 }, (_, i) => {
    const c = clip(String(i));
    if (i < 11999) c.anchor = { targetClipId: String(i + 1), cueId: 'first', offsetTicks: -10 };
    return c;
  });
  const doc = work(track('voice', 'voice', ...clips));
  expect(resolveTimeline(doc).unresolved).toHaveLength(0);
  const [a, b, c, d, e] = doc.tracks.flatMap((t) => t.clips);
  if (!a || !b || !c || !d || !e) throw new Error('缺少测试片段');
  a.anchor = { targetClipId: '1', cueId: 'first', offsetTicks: 0 };
  b.anchor = { targetClipId: '0', cueId: 'first', offsetTicks: 0 };
  c.anchor = { targetClipId: 'absent', cueId: 'first', offsetTicks: 0 };
  d.anchor = { targetClipId: '11999', cueId: 'first', offsetTicks: -20 };
  e.anchor = { targetClipId: '11999', cueId: 'missing', offsetTicks: 0 };
  const result = resolveTimeline(doc);
  expect(result.unresolved.map((u) => u.clipId)).toEqual(['0', '1', '2', '3', '4']);
  expect(result.clips.slice(0, 5).map((item) => item.range)).toEqual(
    [a, b, c, d, e].map((item) => item.range),
  );
});

it('主轨按时间补位并带动叠加层，锁定镜头保持占位', () => {
  const pinned = clip('pinned', 200);
  pinned.locks.locked = true;
  const layer = clip('layer');
  layer.anchor = { targetClipId: 'b', cueId: 'first', offsetTicks: 2 };
  const doc = work(
    track('m', 'main', clip('b', 100), clip('a'), clip('c', 300), pinned),
    track('o', 'overlay', layer),
  );
  const next = executeWorkCommand(doc, { type: 'remove_clip', clipId: 'a' });
  const starts = Object.fromEntries(
    resolveTimeline(next).clips.map((c) => [c.clipId, c.range.startTick]),
  );
  expect(starts).toEqual({ b: 0, c: 300, pinned: 200, layer: 12 });
  expect(resolveTimeline(doc).clips.find((c) => c.clipId === 'layer')?.range.startTick).toBe(112);
});

it('补位不会把锁定镜头后的两个相邻镜头叠在一起', () => {
  const pinned = clip('pinned', 100);
  pinned.locks.locked = true;
  const doc = work(track('m', 'main', clip('a'), pinned, clip('b', 200), clip('c', 300)));
  const next = executeWorkCommand(doc, { type: 'remove_clip', clipId: 'a' });
  expect(resolveTimeline(next).clips.map((c) => c.range.startTick)).toEqual([100, 200, 300]);
});

it('裁剪补位与删除共用主画定稿占位和跨轨挂靠，延长不能挤入定稿镜头', () => {
  const pinned = clip('pinned', 200);
  pinned.locks.locked = true;
  const layer = clip('layer');
  layer.anchor = { targetClipId: 'b', cueId: 'first', offsetTicks: 2 };
  const doc = work(
    track('m', 'main', clip('b', 100), clip('a'), clip('c', 300), pinned),
    track('o', 'overlay', layer),
  );
  const trim = (endTick: number) =>
    executeWorkCommand(doc, {
      type: 'trim_clip',
      clipId: 'a',
      range: { startTick: 0, endTick },
      closeGap: true,
    });
  const starts = (next: typeof doc) =>
    Object.fromEntries(resolveTimeline(next).clips.map((c) => [c.clipId, c.range.startTick]));
  expect(starts(trim(50))).toEqual({ a: 0, b: 50, c: 300, pinned: 200, layer: 62 });
  expect(
    starts(executeWorkCommand(doc, { type: 'remove_clip', clipId: 'a', closeGap: true })),
  ).toEqual({ b: 0, c: 300, pinned: 200, layer: 12 });
  expect(() => trim(150)).toThrow(/定稿锁.*pinned/);
});

it('显式关闭删除补位时，后续主画与其锚点维持原坐标', () => {
  const layer = clip('layer');
  layer.anchor = { targetClipId: 'b', cueId: 'first', offsetTicks: 2 };
  const doc = work(track('m', 'main', clip('a'), clip('b', 100)), track('o', 'overlay', layer));
  const next = executeWorkCommand(doc, { type: 'remove_clip', clipId: 'a', closeGap: false });
  expect(resolveTimeline(next).clips.map((c) => [c.clipId, c.range.startTick])).toEqual([
    ['b', 100],
    ['layer', 112],
  ]);
});
