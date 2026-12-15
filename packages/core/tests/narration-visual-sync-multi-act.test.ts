import { describe, expect, it } from 'vitest';
import {
  createModificationCard,
  executeWorkCommand,
  planVisualSyncToNarration,
  WorkHistoryEngine,
} from '../src/index.js';
import { track, work } from './fixtures.js';
import {
  allRanges,
  applyVoiceRipple,
  buildMultiActWork,
  executeCommands,
  sec,
  shot,
  voice,
} from './visual-sync-fixtures.js';

describe('真实多幕作品修正：主画钳位防错位、整幕叠加与音效底乐跟随', () => {
  it('B-1 真实多幕结构：主画钳位不引发整片漂移，整幕叠加/水印/底乐/点状音效精准跟随并上报告警', () => {
    const before = buildMultiActWork();
    // 第一幕 3 句旁白分别缩至 3.08s / 3.60s / 3.02s（共缩 12.88s）
    const { voiced, audioEdits } = applyVoiceRipple(before, [
      ['s1-1-n', sec(3.08)],
      ['s1-2-n', sec(3.6)],
      ['s1-3-n', sec(3.02)],
    ]);
    const plan = planVisualSyncToNarration(before, voiced, ['s1-1-n', 's1-2-n', 's1-3-n']);

    expect(plan.blockedByLockedClipIds).toEqual([]);
    expect(plan.shrunkMainClipIds).toEqual(['s1-1-v', 's1-2-v', 's1-3-v']);
    expect(plan.clampedMainClips).toEqual([
      {
        clipId: 's1-1-v',
        title: 's1-1-v',
        requestedTicks: sec(3.38),
        appliedTicks: sec(3.31),
        unappliedSeconds: 0.07,
        reason: expect.stringContaining('原语动画'),
      },
      {
        clipId: 's1-2-v',
        title: 's1-2-v',
        requestedTicks: sec(4.48),
        appliedTicks: sec(1.74),
        unappliedSeconds: 2.74,
        reason: expect.stringContaining('原语动画'),
      },
      {
        clipId: 's1-3-v',
        title: 's1-3-v',
        requestedTicks: sec(5.02),
        appliedTicks: sec(1.38),
        unappliedSeconds: 3.64,
        reason: expect.stringContaining('原语动画'),
      },
    ]);
    // 仅第一幕整幕叠加缩短，应进入 beatsNeedRealign；第二、三幕仅平移不变时长，不应误报
    expect(plan.beatsNeedRealign).toEqual(['ov-act1']);

    const card = createModificationCard(before, 'r3-b1-sync', {
      summary: '第一幕变短全轨声画同步',
      commands: [...audioEdits, ...plan.commands],
      tunableParams: [],
      stagingScenePaths: [],
    });
    const history = new WorkHistoryEngine(before).acceptCard(card);
    const after = history.baseWork;
    const ranges = allRanges(after);

    // 1. 钳位不漂移：每幕每个主画起点 === 其首条旁白起点（零错位！）
    const pairs = [
      ['s1-1-v', 's1-1-n'],
      ['s1-2-v', 's1-2-n'],
      ['s1-3-v', 's1-3-n'],
      ['s2-1-v', 's2-1-n'],
      ['s2-2-v', 's2-2-n'],
      ['s3-1-v', 's3-1-n'],
      ['s3-2-v', 's3-2-n'],
      ['s3-3-v', 's3-3-n'],
    ] as const;
    for (const [mainId, voiceId] of pairs) {
      expect(ranges[mainId]?.[0]).toBe(ranges[voiceId]?.[0]);
      expect(ranges[voiceId]?.[1]).toBeLessThanOrEqual(ranges[mainId]?.[1] ?? 0);
    }

    // 第一幕主画共缩 6.43s（23.88 -> 17.45），第 2/3 幕整体前移 6.43s，新片尾 57.24s
    expect(ranges['s1-1-v']).toEqual([sec(0), sec(3.5)]);
    expect(ranges['s1-2-v']).toEqual([sec(3.5), sec(10.19)]);
    expect(ranges['s1-3-v']).toEqual([sec(10.19), sec(17.45)]);
    expect(ranges['s2-1-v']).toEqual([sec(17.45), sec(24.48)]);
    expect(ranges['s2-2-v']).toEqual([sec(24.48), sec(34.26)]);
    expect(ranges['s3-3-v']).toEqual([sec(48.06), sec(57.24)]);

    // 旁白回退后，第 1 幕 3 句各自末尾保留镜内停顿，第 2 幕起精准对齐主画
    expect(ranges['s1-1-n']).toEqual([sec(0), sec(3.08)]);
    expect(ranges['s1-2-n']).toEqual([sec(3.5), sec(7.1)]);
    expect(ranges['s1-3-n']).toEqual([sec(10.19), sec(13.21)]);
    expect(ranges['s2-1-n']).toEqual([sec(17.45), sec(24.13)]);
    expect(ranges['s3-3-n']).toEqual([sec(48.06), sec(56.64)]);

    // 2. 整幕叠加前移并缩短，不改 props；水印裁到新片尾 57.24s
    expect(ranges['ov-act1']).toEqual([sec(0), sec(17.45)]);
    expect(ranges['ov-act2']).toEqual([sec(17.45), sec(34.26)]);
    expect(ranges['ov-act3']).toEqual([sec(34.26), sec(57.24)]);
    expect(ranges['ov-watermark']).toEqual([sec(0), sec(57.24)]);
    const ovAct1After = after.tracks
      .find(({ id }) => id === 'overlay')
      ?.clips.find(({ id }) => id === 'ov-act1');
    expect(ovAct1After?.takes[0]?.payload).toEqual(
      before.tracks.find(({ id }) => id === 'overlay')?.clips[0]?.takes[0]?.payload,
    );

    // 3. 铺满全片底乐裁到新片尾 57.24s，保留淡入/淡出时长与循环相位
    expect(ranges['bgm-full']).toEqual([sec(0), sec(57.24)]);
    const bgmAfter = after.tracks
      .find(({ id }) => id === 'bgm')
      ?.clips.find(({ id }) => id === 'bgm-full');
    expect(bgmAfter?.effects[0]).toMatchObject({
      kind: 'gain',
      range: { startTick: 0, endTick: sec(57.24) },
      gainDb: -18,
      fadeInTicks: sec(0.5),
      fadeOutTicks: sec(1.2),
    });
    expect(bgmAfter?.takes[0]?.payload).toMatchObject({
      kind: 'media',
      playback: { mode: 'play', loop: true },
      loopOffsetTicks: 12_000,
    });

    // 4. 点状音效跟随主画（超尾夹回），跨切点短音效跟随，局部长音频不动
    expect(ranges['sfx-act1-tail']).toEqual([sec(17.33), sec(17.45)]);
    expect(ranges['sfx-act2']).toEqual([sec(33.83), sec(34.13)]);
    expect(ranges['sfx-chime']).toEqual([sec(34.07), sec(34.87)]);
    expect(ranges['audio-partial-bed']).toEqual([sec(23.88), sec(54.49)]);

    // 5. 整张卡单次撤销完全恢复原状
    expect(history.undo().baseWork).toStrictEqual(before);
  });

  it('铺满全片底乐含独立尾部淡出特效时，裁尾同时左移淡出窗并保持淡出时长', () => {
    const before = buildMultiActWork();
    const bgmClip = before.tracks.find(({ id }) => id === 'bgm')?.clips[0];
    if (!bgmClip) throw new Error('缺少底乐片段');
    bgmClip.effects = [
      {
        id: 'tail-fade',
        kind: 'gain',
        range: { startTick: sec(61.67), endTick: sec(63.67) },
        gainDb: -18,
        fadeOutTicks: sec(2),
      },
    ];
    const { voiced } = applyVoiceRipple(before, [
      ['s1-1-n', sec(3.08)],
      ['s1-2-n', sec(3.6)],
      ['s1-3-n', sec(3.02)],
    ]);
    const plan = planVisualSyncToNarration(before, voiced, ['s1-1-n', 's1-2-n', 's1-3-n']);
    const after = executeCommands(voiced, plan.commands);
    const afterBgm = after.tracks.find(({ id }) => id === 'bgm')?.clips[0];
    expect(afterBgm?.range).toEqual({ startTick: 0, endTick: sec(57.24) });
    expect(afterBgm?.effects).toEqual([
      {
        id: 'tail-fade',
        kind: 'gain',
        range: { startTick: sec(55.24), endTick: sec(57.24) },
        gainDb: -18,
        fadeOutTicks: sec(2),
      },
    ]);
  });

  it('叠加片段起止点落在主画间隙时按左侧主画位移映射', () => {
    const before = work(
      track('main', 'main', shot('s1', sec(0), sec(6)), shot('s2', sec(7), sec(13))),
      track('voice', 'voice', voice('v1', sec(0), sec(6)), voice('v2', sec(7), sec(13))),
      track('overlay', 'overlay', shot('gap-span', sec(6.3), sec(13))),
    );
    const { voiced } = applyVoiceRipple(before, [['v1', sec(4)]]);
    const plan = planVisualSyncToNarration(before, voiced, ['v1']);
    const after = executeCommands(voiced, plan.commands);
    // s1: [0, 4s], gap 1s, s2: [5s, 11s]; gap-span 起点距 s1 尾 +0.3s -> 4.3s，终点贴 s2 尾 -> 11s
    expect(allRanges(after)['gap-span']).toEqual([sec(4.3), sec(11)]);
  });

  it('整幕叠加、水印、底乐或点状音效任一定稿锁均整组拦截', () => {
    const before = buildMultiActWork();
    const { voiced } = applyVoiceRipple(before, [
      ['s1-1-n', sec(3.08)],
      ['s1-2-n', sec(3.6)],
      ['s1-3-n', sec(3.02)],
    ]);
    for (const lockedId of ['ov-act1', 'ov-watermark', 'bgm-full', 'sfx-act2'] as const) {
      const lockedBefore = executeWorkCommand(before, { type: 'lock_clip', clipId: lockedId });
      const lockedVoiced = executeWorkCommand(voiced, { type: 'lock_clip', clipId: lockedId });
      const plan = planVisualSyncToNarration(lockedBefore, lockedVoiced, [
        's1-1-n',
        's1-2-n',
        's1-3-n',
      ]);
      expect(plan.commands).toEqual([]);
      expect(plan.blockedByLockedClipIds).toEqual([lockedId]);
    }
  });

  it('变长行为与 compress_gaps 均不回归', () => {
    const before = buildMultiActWork();
    // 1. 变长：s1-1-n 从 6.46s 延长到 8.46s（超出 s1-1-v 原尾 6.81s 共 1.65s，主画与整幕叠加顺延 +1.65s）
    const { voiced: extended } = applyVoiceRipple(before, [['s1-1-n', sec(8.46)]]);
    const extPlan = planVisualSyncToNarration(before, extended, ['s1-1-n']);
    expect(extPlan.clampedMainClips).toEqual([]);
    expect(extPlan.beatsNeedRealign).toEqual(['ov-act1']);
    const afterExt = executeCommands(extended, extPlan.commands);
    const extRanges = allRanges(afterExt);
    expect(extRanges['s1-1-v']).toEqual([sec(0), sec(8.46)]);
    expect(extRanges['ov-act1']).toEqual([sec(0), sec(25.53)]);
    expect(extRanges['ov-act2']).toEqual([sec(25.53), sec(42.34)]);
    expect(extRanges['sfx-act2']).toEqual([sec(41.91), sec(42.21)]);
    // 变长时不截断全片水印/底乐
    expect(extRanges['ov-watermark']).toEqual([sec(0), sec(63.67)]);
    expect(extRanges['bgm-full']).toEqual([sec(0), sec(63.67)]);

    // 2. compress_gaps（allowShrink: false）：变短时不收缩任何主画/叠加/底乐
    const { voiced: shrunk } = applyVoiceRipple(before, [['s1-1-n', sec(3.08)]]);
    const keepPlan = planVisualSyncToNarration(before, shrunk, ['s1-1-n'], {
      allowShrink: false,
    });
    expect(keepPlan).toEqual({
      commands: [],
      blockedByLockedClipIds: [],
      extendedMainClipIds: [],
      shrunkMainClipIds: [],
      clampedMainClips: [],
      beatsNeedRealign: [],
      beatsNeedRealignDetails: [],
      occlusionRelaxedMainClipIds: [],
    });
  });
});
