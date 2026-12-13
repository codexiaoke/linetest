import { expect, it } from 'vitest';
import { shotCompositionAt } from '../src/index.js';
import type { AssetUnderstanding, ShotComposition } from '@linetest/contracts';

const range = { startTick: 60000, endTick: 120000 };
const sourceRange = { startTick: 15000, endTick: 45000 };
const first: ShotComposition = {
  faceCount: 0,
  faces: [],
  subjects: [],
  text: [],
  emptyArea: { x: 0, y: 0, width: 1, height: 1 },
};
const second: ShotComposition = {
  ...first,
  emptyArea: null,
  subjects: [{ x: 0, y: 0, width: 1, height: 1, confidence: 0.9, category: 'person' }],
};
const shots: AssetUnderstanding['shots'] = [
  { index: 0, score: 0, startTick: 0, endTick: 30000, composition: first },
  { index: 1, score: 60, startTick: 30000, endTick: 60000, composition: second },
];

it('按左闭右开取段，在切点切换，素材耗尽延续尾帧，未知分析不当作空白', () => {
  const sample = (tick: number) => shotCompositionAt(range, { sourceRange }, tick, { shots });
  expect(sample(59999)).toBeUndefined();
  expect(sample(60000)).toBe(first);
  expect(sample(74999)).toBe(first);
  expect(sample(75000)).toBe(second);
  expect(sample(119999)).toBe(second);
  expect(sample(120000)).toBeUndefined();
  expect(shotCompositionAt(range, {}, 60001, { shots: [] })).toBeUndefined();
});
it('倍速、倒放、循环、隐式取段与定格沿用画面采样时刻', () => {
  const play = { mode: 'play' as const, speed: 2, loop: true, reverse: false };
  expect(shotCompositionAt(range, { sourceRange, playback: play }, 67500, { shots })).toBe(second);
  expect(shotCompositionAt(range, { sourceRange, playback: play }, 75000, { shots })).toBe(first);
  expect(
    shotCompositionAt(range, { sourceRange, playback: { ...play, reverse: true } }, 67499, {
      shots,
    }),
  ).toBe(second);
  expect(
    shotCompositionAt(range, { sourceRange, playback: { ...play, reverse: true } }, 67500, {
      shots,
    }),
  ).toBe(first);
  expect(
    shotCompositionAt(
      range,
      { sourceRange, implicitPlaybackOrigin: { durationTicks: 90000, offsetTicks: 30000 } },
      60000,
      { shots },
    ),
  ).toBe(second);
  const freeze = { mode: 'freeze' as const, sourceFrame: 15 };
  expect(
    shotCompositionAt(
      range,
      { playback: freeze },
      60000,
      { shots },
      { numerator: 30, denominator: 1 },
    ),
  ).toBe(second);
  expect(shotCompositionAt(range, { playback: freeze }, 60000, { shots })).toBeUndefined();
});
