import type { TransitionSpec, WorkDocument } from '@linetest/contracts';
import { describe, expect, it } from 'vitest';
import {
  createModificationCard,
  executeWorkCommand,
  MIN_MAIN_CLIP_DURATION_TICKS,
  planVisualSyncToNarration,
  resolveTimeline,
  WorkHistoryEngine,
} from '../src/index.js';
import { clip, track, work } from './fixtures.js';
import {
  allRanges,
  applyVoiceRipple,
  executeCommands,
  sec,
  shot,
  trim,
  visualRanges,
  voice,
} from './visual-sync-fixtures.js';

function rangeSpan(ranges: Record<string, number[]>, id: string): number {
  const entry = ranges[id];
  return entry ? (entry[1] ?? 0) - (entry[0] ?? 0) : 0;
}

describe('旁白变短时的主画同步收缩与安全边界', () => {
  it('占位 6s 旁白变短并带句尾气口时，主画同步收缩并前移，单卡可整体撤销', () => {
    const before = work(
      track(
        'main',
        'main',
        shot('s1', sec(0), sec(6)),
        shot('s2', sec(6), sec(12)),
        shot('s3', sec(12), sec(15)),
      ),
      track('voice', 'voice', voice('v1', sec(0), sec(5.5)), voice('v2', sec(6), sec(11.5))),
    );
    const { voiced, audioEdits } = applyVoiceRipple(before, [
      ['v1', sec(3.5)],
      ['v2', sec(4.5)],
    ]);
    // v1: [0, 3.5s], v2 保留 0.5s 气口前移至 [4s, 8.5s]
    expect(allRanges(voiced)).toMatchObject({
      v1: [sec(0), sec(3.5)],
      v2: [sec(4), sec(8.5)],
    });

    const plan = planVisualSyncToNarration(before, voiced, ['v1', 'v2']);
    expect(plan.blockedByLockedClipIds).toEqual([]);
    expect(plan.extendedMainClipIds).toEqual([]);
    expect(plan.shrunkMainClipIds).toEqual(['s1', 's2']);

    const card = createModificationCard(before, 'shrink-sync', {
      summary: '真实配音变短同步收拢声画',
      commands: [...audioEdits, ...plan.commands],
      tunableParams: [],
      stagingScenePaths: [],
    });
    const history = new WorkHistoryEngine(before).acceptCard(card);
    // s1 保留 0.5s 尾气口缩至 [0, 4s]，s2 缩至 [4s, 9s]，无旁白尾幕 s3 跟随前移至 [9s, 12s]
    expect(visualRanges(history.baseWork)).toEqual({
      s1: [sec(0), sec(4)],
      s2: [sec(4), sec(9)],
      s3: [sec(9), sec(12)],
    });
    expect(history.undo().baseWork).toStrictEqual(before);
  });

  it('allowShrink 为 false 或后段旁白未前移时，不收缩留黑场且不抢跑', () => {
    const before = work(
      track('main', 'main', shot('s1', sec(0), sec(6)), shot('s2', sec(6), sec(12))),
      track('voice', 'voice', voice('v1', sec(0), sec(6)), voice('v2', sec(6), sec(12))),
    );
    // 模拟 compress_gaps：v1 缩到 4s，v2 仍停留在 6s 并缩到 10s
    const voiced = executeCommands(before, [
      trim('v1', sec(0), sec(4)),
      trim('v2', sec(6), sec(10)),
    ]);
    expect(planVisualSyncToNarration(before, voiced, ['v1', 'v2'], { allowShrink: false })).toEqual(
      {
        commands: [],
        extendedMainClipIds: [],
        shrunkMainClipIds: [],
        blockedByLockedClipIds: [],
        clampedMainClips: [],
        beatsNeedRealign: [],
        beatsNeedRealignDetails: [],
        occlusionRelaxedMainClipIds: [],
      },
    );
    // 即使默认 allowShrink=true，由于 v2 未前移，s1 不得缩出黑场，仅尾幕 s2 可收缩
    const partial = planVisualSyncToNarration(before, voiced, ['v1', 'v2']);
    const after = executeCommands(voiced, partial.commands);
    expect(visualRanges(after)).toEqual({
      s1: [sec(0), sec(6)],
      s2: [sec(6), sec(10)],
    });
  });

  it('带叠化转场时主画同步收缩并前移，精确保留原转场重叠量', () => {
    const dissolve = (fromClipId: string, toClipId: string): TransitionSpec => ({
      id: `${fromClipId}-${toClipId}`,
      fromClipId,
      toClipId,
      kind: 'fade',
      durationTicks: sec(0.4),
    });
    const before: WorkDocument = {
      ...work(
        track(
          'main',
          'main',
          shot('s1', sec(0), sec(6)),
          shot('s2', sec(5.6), sec(11.6)),
          shot('s3', sec(11.2), sec(17.2)),
        ),
        track(
          'voice',
          'voice',
          voice('v1', sec(0), sec(5.6)),
          voice('v2', sec(5.6), sec(11.2)),
          voice('v3', sec(11.2), sec(17.2)),
        ),
      ),
      transitions: [dissolve('s1', 's2'), dissolve('s2', 's3')],
    };
    const { voiced } = applyVoiceRipple(before, [
      ['v1', sec(3.6)],
      ['v2', sec(4.6)],
      ['v3', sec(3)],
    ]);
    const plan = planVisualSyncToNarration(before, voiced, ['v1', 'v2', 'v3']);
    expect(plan.shrunkMainClipIds).toEqual(['s1', 's2', 's3']);
    const after = plan.commands.reduce(
      (draft, command) => executeWorkCommand(draft, command, { source: 'agent' }),
      voiced,
    );
    const main = resolveTimeline(after)
      .clips.filter(({ trackId }) => trackId === 'main')
      .map(({ clipId, range }) => [clipId, range.startTick, range.endTick]);
    expect(main).toEqual([
      ['s1', sec(0), sec(4)],
      ['s2', sec(3.6), sec(8.6)],
      ['s3', sec(8.2), sec(11.2)],
    ]);
    expect(after.transitions).toEqual(before.transitions);
  });

  it('词锚、主画挂靠、所属未挂靠叠加轨跟随前移，铺满全片水印与底乐裁至新片尾', () => {
    const wordAnchored = {
      ...shot('word-badge', 0, sec(1)),
      anchor: { targetClipId: 'v2', cueId: 'v2-word', offsetTicks: sec(0.5) },
    };
    const mainAnchored = {
      ...shot('cue-badge', 0, sec(1)),
      anchor: { targetClipId: 's2', cueId: 'cue', offsetTicks: sec(1) },
    };
    const containedOverlay = shot('shot2-callout', sec(6.5), sec(8.5));
    const watermark = shot('watermark', sec(0), sec(12));
    const bgm = {
      ...clip('bgm', sec(0)),
      range: { startTick: sec(0), endTick: sec(12) },
    };
    const before = work(
      track('main', 'main', shot('s1', sec(0), sec(6)), shot('s2', sec(6), sec(12))),
      track('voice', 'voice', voice('v1', sec(0), sec(6)), voice('v2', sec(6), sec(12))),
      track('overlay', 'overlay', wordAnchored, mainAnchored, containedOverlay, watermark),
      track('audio', 'audio', bgm),
    );
    const { voiced } = applyVoiceRipple(before, [
      ['v1', sec(4)],
      ['v2', sec(5)],
    ]);
    const plan = planVisualSyncToNarration(before, voiced, ['v1', 'v2']);
    const after = executeCommands(voiced, plan.commands);
    expect(allRanges(after)).toEqual({
      s1: [sec(0), sec(4)],
      s2: [sec(4), sec(9)],
      v1: [sec(0), sec(4)],
      v2: [sec(4), sec(9)],
      'word-badge': [sec(4.5), sec(5.5)],
      'cue-badge': [sec(5), sec(6)],
      'shot2-callout': [sec(4.5), sec(6.5)],
      watermark: [sec(0), sec(9)],
      bgm: [sec(0), sec(9)],
    });
  });

  it('收缩时遇到定稿主画、定稿叠加轨或跨轨定稿元素均整组拦截并列出阻挡片段', () => {
    const containedOverlay = shot('shot2-callout', sec(6.5), sec(8.5));
    const before = work(
      track('main', 'main', shot('s1', sec(0), sec(6)), shot('s2', sec(6), sec(12))),
      track('voice', 'voice', voice('v1', sec(0), sec(6)), voice('v2', sec(6), sec(12))),
      track('overlay', 'overlay', containedOverlay),
    );
    const { voiced } = applyVoiceRipple(before, [
      ['v1', sec(4)],
      ['v2', sec(5)],
    ]);
    for (const lockedId of ['s1', 's2', 'shot2-callout'] as const) {
      const lockedBefore = executeWorkCommand(before, { type: 'lock_clip', clipId: lockedId });
      const lockedVoiced = executeWorkCommand(voiced, { type: 'lock_clip', clipId: lockedId });
      expect(planVisualSyncToNarration(lockedBefore, lockedVoiced, ['v1', 'v2'])).toEqual({
        commands: [],
        extendedMainClipIds: [],
        shrunkMainClipIds: [],
        blockedByLockedClipIds: [lockedId],
        clampedMainClips: [],
        beatsNeedRealign: [],
        beatsNeedRealignDetails: [],
        occlusionRelaxedMainClipIds: [],
      });
    }
  });

  it('遵守 0.5 秒、原语动作、原理模板 beats/stages 与挂靠 cue 的最短安全时长，不删片段', () => {
    const tinyTarget = shot('tiny', sec(0), sec(6));
    const animatedPrimitive = {
      ...shot('prim-anim', sec(6), sec(12)),
      activeTakeId: 'take-1',
      takes: [
        {
          id: 'take-1',
          label: '带动作原语',
          payload: {
            kind: 'primitive_scene' as const,
            objects: [{ id: 'box', kind: 'callout_card' as const, title: '标题', body: '正文' }],
            actions: [
              {
                id: 'step-1',
                targetId: 'box',
                kind: 'highlight' as const,
                timing: { atTick: sec(3.5) },
                durationTicks: sec(0.5),
                params: {},
              },
            ],
          },
        },
      ],
    };
    const stagedTemplate = {
      ...shot('staged-tpl', sec(12), sec(18)),
      activeTakeId: 'take-1',
      takes: [
        {
          id: 'take-1',
          label: '多阶段原理模板',
          payload: {
            kind: 'custom_scene' as const,
            path: 'scenes/demo.ts',
            runtime: 'canvas2d' as const,
            props: {
              stages: [
                { at: 0, props: { title: '阶段一' } },
                { at: 3.0, props: { title: '阶段二', beats: [0, 0.8] } },
              ],
            },
          },
        },
      ],
    };
    const proportionalCustom = {
      ...shot('prop-custom', sec(18), sec(24)),
      activeTakeId: 'take-1',
      takes: [
        {
          id: 'take-1',
          label: '按比例自定义画面',
          payload: {
            kind: 'custom_scene' as const,
            path: 'scenes/ratio.ts',
            runtime: 'canvas2d' as const,
            props: { title: '按比例渲染' },
          },
        },
      ],
    };
    const cueHolder = {
      ...shot('cue-holder', sec(24), sec(30)),
      cues: [{ id: 'late-cue', label: '晚锚点', atTick: sec(4.2) }],
    };
    const cueFollower = {
      ...shot('cue-follower', 0, sec(1)),
      anchor: { targetClipId: 'cue-holder', cueId: 'late-cue', offsetTicks: 0 },
    };
    const before = work(
      track(
        'main',
        'main',
        tinyTarget,
        animatedPrimitive,
        stagedTemplate,
        proportionalCustom,
        cueHolder,
      ),
      track(
        'voice',
        'voice',
        voice('v1', sec(0), sec(6)),
        voice('v2', sec(6), sec(12)),
        voice('v3', sec(12), sec(18)),
        voice('v4', sec(18), sec(24)),
        voice('v5', sec(24), sec(30)),
      ),
      track('overlay', 'overlay', cueFollower),
    );
    const { voiced } = applyVoiceRipple(before, [
      ['v1', sec(0.2)],
      ['v2', sec(2)],
      ['v3', sec(2)],
      ['v4', sec(3)],
      ['v5', sec(2)],
    ]);
    const plan = planVisualSyncToNarration(before, voiced, ['v1', 'v2', 'v3', 'v4', 'v5']);
    const after = executeCommands(voiced, plan.commands);
    const ranges = visualRanges(after);
    // tiny 不短于 0.5s；prim-anim 不短于动作结束 4.0s；staged-tpl 不短于 3.0+0.8+0.5=4.3s；
    // 因前序钳位已同步回退后续旁白，prop-custom 无绝对时间锚点得以正常缩至 3.0s；cue-holder 不短于 late-cue+1 tick
    expect(rangeSpan(ranges, 'tiny')).toBe(MIN_MAIN_CLIP_DURATION_TICKS);
    expect(rangeSpan(ranges, 'prim-anim')).toBe(sec(4));
    expect(rangeSpan(ranges, 'staged-tpl')).toBe(sec(4.3));
    expect(rangeSpan(ranges, 'prop-custom')).toBe(sec(3));
    expect(rangeSpan(ranges, 'cue-holder')).toBe(sec(4.2) + 1);
    const finalAll = allRanges(after);
    for (const [vId, mId] of [
      ['v1', 'tiny'],
      ['v2', 'prim-anim'],
      ['v3', 'staged-tpl'],
      ['v4', 'prop-custom'],
      ['v5', 'cue-holder'],
    ] as const) {
      expect(finalAll[vId]?.[0]).toBe(ranges[mId]?.[0]);
    }
    expect(plan.clampedMainClips.map((item) => item.clipId)).toEqual([
      'tiny',
      'prim-anim',
      'staged-tpl',
      'cue-holder',
    ]);
    expect(plan.beatsNeedRealign).toEqual(['staged-tpl']);
    expect(resolveTimeline(after).unresolved).toEqual([]);
    expect(after.tracks.find(({ id }) => id === 'main')?.clips).toHaveLength(5);

    // 单独验证无显式 beats/stages 的自定义画面按真实配音时长 6s -> 4s 正常收缩
    const soloBefore = work(
      track('main', 'main', {
        ...proportionalCustom,
        range: { startTick: sec(0), endTick: sec(6) },
      }),
      track('voice', 'voice', voice('solo-v', sec(0), sec(6))),
    );
    const { voiced: soloVoiced } = applyVoiceRipple(soloBefore, [['solo-v', sec(4)]]);
    const soloPlan = planVisualSyncToNarration(soloBefore, soloVoiced, ['solo-v']);
    expect(soloPlan.shrunkMainClipIds).toEqual(['prop-custom']);
    expect(visualRanges(executeCommands(soloVoiced, soloPlan.commands))).toEqual({
      'prop-custom': [sec(0), sec(4)],
    });
  });

  it('多句混合有长有短时同时处理延展、收缩与反向位移且每步无重叠', () => {
    const before = work(
      track(
        'main',
        'main',
        shot('s1', sec(0), sec(6)),
        shot('s2', sec(6), sec(12)),
        shot('s3', sec(12), sec(18)),
        shot('s4', sec(18), sec(24)),
      ),
      track(
        'voice',
        'voice',
        voice('v1', sec(0), sec(6)),
        voice('v2', sec(6), sec(12)),
        voice('v3', sec(12), sec(18)),
        voice('v4', sec(18), sec(24)),
      ),
    );
    // 第 1 句变长 6s->8s，第 2 句变短 6s->3s，第 3 句变长 6s->7s，第 4 句变短 6s->4s
    const { voiced } = applyVoiceRipple(before, [
      ['v1', sec(8)],
      ['v2', sec(3)],
      ['v3', sec(7)],
      ['v4', sec(4)],
    ]);
    const plan = planVisualSyncToNarration(before, voiced, ['v1', 'v2', 'v3', 'v4']);
    expect(plan.extendedMainClipIds).toEqual(['s1', 's3']);
    expect(plan.shrunkMainClipIds).toEqual(['s2', 's4']);
    const after = executeCommands(voiced, plan.commands);
    expect(visualRanges(after)).toEqual({
      s1: [sec(0), sec(8)],
      s2: [sec(8), sec(11)],
      s3: [sec(11), sec(18)],
      s4: [sec(18), sec(22)],
    });
  });
});
