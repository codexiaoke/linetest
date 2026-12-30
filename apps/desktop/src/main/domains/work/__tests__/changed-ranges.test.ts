import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WORK_VISUAL_THEME,
  WorkDocumentSchema,
  type Clip,
  type RationalFps,
  type WorkDocument,
} from '@linetest/contracts';
import { resolveTimeline, secToTicks, tickRangeToFrameBounds } from '@linetest/core';
import { diffChangedRangesSec } from '../cards/changed-ranges.js';

function makeSceneClip(
  id: string,
  startSec: number,
  endSec: number,
  path = `scenes/${id}.ts`,
): Clip {
  return {
    id,
    title: id,
    range: { startTick: secToTicks(startSec), endTick: secToTicks(endSec) },
    cues: [],
    aspectOverrides: {},
    activeTakeId: 'take-1',
    takes: [
      {
        id: 'take-1',
        label: 'v1',
        payload: { kind: 'custom_scene', runtime: 'html', path, props: {} },
      },
    ],
    effects: [],
    locks: { locked: false, elementIds: [] },
    provenance: [],
  };
}

function makeWork(
  clips: Clip[],
  fps: RationalFps = { numerator: 30, denominator: 1 },
  variables?: WorkDocument['variables'],
): WorkDocument {
  return WorkDocumentSchema.parse({
    schemaVersion: 1,
    metadata: { id: 'work-1', title: '测试作品' },
    aspectRatio: '16:9',
    fps,
    visualTheme: { ...DEFAULT_WORK_VISUAL_THEME },
    ...(variables && { variables }),
    tracks: [{ id: 'main', kind: 'main', title: '主画面', clips }],
    transitions: [],
    annotations: [],
    assets: [],
  });
}

function assertBoundsWithinTimeline(work: WorkDocument, ranges: [number, number][] | undefined) {
  expect(ranges).toBeDefined();
  if (!ranges) return;
  const total = resolveTimeline(work).clips.reduce((max, clip) => Math.max(max, clip.endFrame), 0);
  for (const [startSec, endSec] of ranges) {
    const startTick = secToTicks(startSec);
    const endTick = secToTicks(endSec);
    expect(startTick).toBeLessThan(endTick);
    const bounds = tickRangeToFrameBounds({ startTick, endTick }, work.fps);
    expect(bounds.startFrame).toBeLessThan(bounds.endFrame);
    expect(bounds.endFrame).toBeLessThanOrEqual(total);
  }
}

describe('diffChangedRangesSec', () => {
  it('新增、局部替换与非相邻多处修改返回精确分区间', () => {
    const before = makeWork([
      makeSceneClip('c1', 0, 4),
      makeSceneClip('c2', 4, 8),
      makeSceneClip('c3', 8, 12),
    ]);
    const replaced = structuredClone(before);
    const mainTrack = replaced.tracks[0];
    const firstClip = mainTrack?.clips[0];
    const thirdClip = mainTrack?.clips[2];
    expect(firstClip && thirdClip).toBeTruthy();
    if (!firstClip || !thirdClip) return;
    firstClip.takes.push({
      id: 'take-2',
      label: 'v2',
      payload: { kind: 'custom_scene', runtime: 'html', path: 'scenes/c1-v2.ts', props: {} },
    });
    firstClip.activeTakeId = 'take-2';
    thirdClip.effects = [
      {
        id: 'fx-1',
        kind: 'color_grade',
        preset: 'golden_hour',
        intensity: 0.6,
        range: { startTick: 0, endTick: secToTicks(4) },
      },
    ];

    const ranges = diffChangedRangesSec(before, replaced);
    expect(ranges).toEqual([
      [0, 4],
      [8, 12],
    ]);
    assertBoundsWithinTimeline(replaced, ranges);
  });

  it('波纹平移、片尾删除、转场接口与变量更新各自命中准确范围', () => {
    const before = makeWork([
      makeSceneClip('c1', 0, 4),
      makeSceneClip('c2', 4, 8),
      makeSceneClip('c3', 8, 12),
    ]);

    const rippled = makeWork([
      makeSceneClip('c1', 0, 3),
      makeSceneClip('c2', 3, 7),
      makeSceneClip('c3', 7, 11),
    ]);
    const rippleRanges = diffChangedRangesSec(before, rippled);
    expect(rippleRanges).toEqual([[0, 11]]);
    assertBoundsWithinTimeline(rippled, rippleRanges);

    const tailRemoved = makeWork([makeSceneClip('c1', 0, 4), makeSceneClip('c2', 4, 8)]);
    const tailRanges = diffChangedRangesSec(before, tailRemoved);
    expect(tailRanges).toHaveLength(1);
    const tailWindow = tailRanges?.[0];
    expect(tailWindow?.[1]).toBe(8);
    expect(tailWindow?.[0]).toBeGreaterThan(7);
    assertBoundsWithinTimeline(tailRemoved, tailRanges);

    const withTransition = structuredClone(before);
    withTransition.transitions.push({
      id: 'tr-1',
      fromClipId: 'c1',
      toClipId: 'c2',
      kind: 'fade',
      durationTicks: secToTicks(0.5),
      easing: 'smooth',
    });
    const trRanges = diffChangedRangesSec(before, withTransition);
    expect(trRanges).toEqual([[3.5, 4.5]]);
    assertBoundsWithinTimeline(withTransition, trRanges);

    const withVars = makeWork(
      [
        makeSceneClip('c1', 0, 4),
        {
          ...makeSceneClip('c2', 4, 8),
          takes: [
            {
              id: 'take-1',
              label: 'v1',
              payload: {
                kind: 'custom_scene',
                runtime: 'html',
                path: 'scenes/c2.ts',
                templateId: 'html_kinetic_headline',
                props: { headline: { $var: 'metric' } },
              },
            },
          ],
        },
        makeSceneClip('c3', 8, 12),
      ],
      undefined,
      [{ id: 'metric', label: '指标', value: '100' }],
    );
    const varUpdated = structuredClone(withVars);
    varUpdated.variables = [{ id: 'metric', label: '指标', value: '200' }];
    const varRanges = diffChangedRangesSec(withVars, varUpdated);
    expect(varRanges).toEqual([[4, 8]]);
    assertBoundsWithinTimeline(varUpdated, varRanges);
  });

  it('全局画幅、主题、全局混音与纯元数据改动省略 changedRangesSec', () => {
    const before = makeWork([makeSceneClip('c1', 0, 4)]);
    const portrait = { ...structuredClone(before), aspectRatio: '9:16' as const };
    expect(diffChangedRangesSec(before, portrait)).toBeUndefined();

    const rethemed = structuredClone(before);
    rethemed.visualTheme.accent = '#ef4444';
    expect(diffChangedRangesSec(before, rethemed)).toBeUndefined();

    const remixed = {
      ...structuredClone(before),
      audioMix: { duckingEnabled: false, duckingGainDb: -6 },
    };
    expect(diffChangedRangesSec(before, remixed)).toBeUndefined();

    const retitled = structuredClone(before);
    retitled.metadata.title = '新片名';
    expect(diffChangedRangesSec(before, retitled)).toBeUndefined();

    expect(diffChangedRangesSec(before, makeWork([]))).toBeUndefined();
  });

  it.each<RationalFps>([
    { numerator: 24, denominator: 1 },
    { numerator: 24000, denominator: 1001 },
    { numerator: 30000, denominator: 1001 },
    { numerator: 60, denominator: 1 },
  ])('有理帧率 %j 下极短改动回算帧边界零漂移', (fps) => {
    const before = makeWork([makeSceneClip('c1', 0, 3)], fps);
    const after = makeWork([makeSceneClip('c1', 0, 3), makeSceneClip('c2', 3, 3.05)], fps);
    const ranges = diffChangedRangesSec(before, after);
    assertBoundsWithinTimeline(after, ranges);
  });
});
