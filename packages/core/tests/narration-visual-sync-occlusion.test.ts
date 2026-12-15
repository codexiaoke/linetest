import { WorkDocumentSchema, type Take, type WorkDocument } from '@linetest/contracts';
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
  primitiveWithAction,
  sec,
  shot,
  voice,
} from './visual-sync-fixtures.js';

describe('被不透明原理模板完全遮挡的主画放开动画钳位与点名明细', () => {
  const titledPrimitiveWithAction = (
    id: string,
    title: string,
    startSec: number,
    endSec: number,
    actionEndSec: number,
  ) => ({
    ...primitiveWithAction(id, startSec, endSec, actionEndSec),
    title,
  });

  const principleOverlay = (
    id: string,
    title: string,
    startSec: number,
    endSec: number,
    options?: {
      templateId?: Extract<Take['payload'], { kind: 'custom_scene' }>['templateId'];
      transform?: WorkDocument['tracks'][number]['clips'][number]['transform'];
      aspectOverrides?: WorkDocument['tracks'][number]['clips'][number]['aspectOverrides'];
      props?: Extract<Take['payload'], { kind: 'custom_scene' }>['props'];
    },
  ) => ({
    ...shot(id, sec(startSec), sec(endSec)),
    title,
    ...(options?.transform ? { transform: options.transform } : {}),
    aspectOverrides: options?.aspectOverrides ?? {},
    activeTakeId: 'take-1',
    takes: [
      {
        id: 'take-1',
        label: title,
        payload: {
          kind: 'custom_scene' as const,
          path: `scenes/${id}.ts`,
          runtime: 'canvas2d' as const,
          ...(options?.templateId !== undefined ? { templateId: options.templateId } : {}),
          props: options?.props ?? {
            stages: [
              { at: 0, props: { title: '阶段一' } },
              { at: 8, props: { title: '阶段二', beats: [0.5, 2.5] } },
            ],
          },
        },
      },
    ],
  });

  function buildRealActStructureWork(
    overlayClips: WorkDocument['tracks'][number]['clips'],
  ): WorkDocument {
    return WorkDocumentSchema.parse({
      ...work(),
      tracks: [
        track(
          'main',
          'main',
          // 第一幕（3 镜头，结构与真机第 1 幕一致：动作最晚分别到 3.50s / 6.69s / 7.26s）
          titledPrimitiveWithAction('s1-1-v', '第一幕 · 镜1 逐词生成', 0, 6.81, 3.5),
          titledPrimitiveWithAction('s1-2-v', '第一幕 · 镜2 显存带宽', 6.81, 15.24, 6.69),
          titledPrimitiveWithAction('s1-3-v', '第一幕 · 镜3 瓶颈根因', 15.24, 23.88, 7.26),
          // 第二幕（2 镜头，不带叠加，动作最晚到 5.00s）
          titledPrimitiveWithAction('s2-1-v', '第二幕 · 镜1 草稿模型', 23.88, 30.91, 5.0),
          titledPrimitiveWithAction('s2-2-v', '第二幕 · 镜2 并行验证', 30.91, 40.69, 5.0),
        ),
        track(
          'voice',
          'voice',
          voice('s1-1-n', sec(0), sec(6.46)),
          voice('s1-2-n', sec(6.81), sec(14.89)),
          voice('s1-3-n', sec(15.24), sec(23.28)),
          voice('s2-1-n', sec(23.88), sec(30.56)),
          voice('s2-2-n', sec(30.91), sec(40.09)),
        ),
        track('overlay', 'overlay', ...overlayClips),
      ],
    });
  }

  it('真机第 1 幕结构：被不透明原理模板完全遮挡的主画放开动画钳位，第 2 幕无遮挡主画仍钳位并带标题', () => {
    const before = buildRealActStructureWork([
      principleOverlay('ov-act1', '第一幕 · 逐词解码与显存带宽', 0, 23.88, {
        templateId: 'principle_timeline_bars',
      }),
    ]);
    // 第 1 幕 3 条旁白缩至真机时长 2.96s / 3.84s / 3.42s；第 2 幕第 1 句缩至 3.20s（期望 3.55s < 动作 5.00s）
    const { voiced, audioEdits } = applyVoiceRipple(before, [
      ['s1-1-n', sec(2.96)],
      ['s1-2-n', sec(3.84)],
      ['s1-3-n', sec(3.42)],
      ['s2-1-n', sec(3.2)],
    ]);
    const plan = planVisualSyncToNarration(before, voiced, [
      's1-1-n',
      's1-2-n',
      's1-3-n',
      's2-1-n',
    ]);

    // 1. 第 1 幕 3 个主画被原理模板完全遮挡：全部放开原语动画下限，不再进入 clampedMainClips
    expect(plan.occlusionRelaxedMainClipIds).toEqual(['s1-1-v', 's1-2-v', 's1-3-v']);
    // 2. 第 2 幕无遮挡主画仍按原语动作时刻（5.00s）钳位，且 clampedMainClips 含其 title
    expect(plan.clampedMainClips).toEqual([
      {
        clipId: 's2-1-v',
        title: '第二幕 · 镜1 草稿模型',
        requestedTicks: sec(3.48),
        appliedTicks: sec(2.03),
        unappliedSeconds: 1.45,
        reason: expect.stringContaining('原语动画'),
      },
    ]);
    // 3. 整幕原理模板叠加起止随之前移/缩短，并在 beatsNeedRealign 与 beatsNeedRealignDetails 中点名上报
    expect(plan.beatsNeedRealign).toEqual(['ov-act1']);
    expect(plan.beatsNeedRealignDetails).toEqual([
      {
        clipId: 'ov-act1',
        title: '第一幕 · 逐词解码与显存带宽',
        trackId: 'overlay',
        templateId: 'principle_timeline_bars',
        startSeconds: 0,
        endSeconds: 11.52,
      },
    ]);

    const card = createModificationCard(before, 'r4-occluded-sync', {
      summary: '被原理模板完全遮挡的主画放开动画钳位',
      commands: [...audioEdits, ...plan.commands],
      tunableParams: [],
      stagingScenePaths: [],
    });
    const after = new WorkHistoryEngine(before).acceptCard(card).baseWork;
    const ranges = allRanges(after);

    // 第 1 幕 3 个主画严格按旁白 + 原尾停顿（0.35s / 0.35s / 0.60s）收缩至 3.31s / 4.19s / 4.02s
    expect(ranges['s1-1-v']).toEqual([sec(0), sec(3.31)]);
    expect(ranges['s1-2-v']).toEqual([sec(3.31), sec(7.5)]);
    expect(ranges['s1-3-v']).toEqual([sec(7.5), sec(11.52)]);
    // 整幕原理模板叠加同步缩至 [0, 11.52s]
    expect(ranges['ov-act1']).toEqual([sec(0), sec(11.52)]);
    // 第 2 幕主画起点与旁白起点零漂移，s2-1-v 停在 5.00s（11.52 -> 16.52），s2-2-v 紧接 16.52
    expect(ranges['s2-1-v']).toEqual([sec(11.52), sec(16.52)]);
    expect(ranges['s2-2-v']).toEqual([sec(16.52), sec(26.3)]);
    for (const [mainId, voiceId] of [
      ['s1-1-v', 's1-1-n'],
      ['s1-2-v', 's1-2-n'],
      ['s1-3-v', 's1-3-n'],
      ['s2-1-v', 's2-1-n'],
      ['s2-2-v', 's2-2-n'],
    ] as const) {
      expect(ranges[mainId]?.[0]).toBe(ranges[voiceId]?.[0]);
    }
  });

  it('被遮挡但本就未触及动画下限的主画不列入 occlusionRelaxedMainClipIds；多段连续原理叠加可共同构成完全遮挡', () => {
    // 用两段首尾相接的满幅原理模板连续覆盖 s1-1-v (0..6.81) 与 s1-2-v (6.81..15.24)
    const before = buildRealActStructureWork([
      principleOverlay('ov-part-a', '原理前段', 0, 10, {
        templateId: 'principle_token_stream',
      }),
      principleOverlay('ov-part-b', '原理后段', 10, 15.24, {
        templateId: 'principle_formula_stage',
      }),
    ]);
    // s1-1-n 仅缩至 5.0s（期望主画 5.35s > 动作 3.50s，不触及动画下限）
    // s1-2-n 缩至 3.84s（期望主画 4.19s < 动作 6.69s，跨接两段原理模板仍算完全遮挡）
    const { voiced } = applyVoiceRipple(before, [
      ['s1-1-n', sec(5.0)],
      ['s1-2-n', sec(3.84)],
    ]);
    const plan = planVisualSyncToNarration(before, voiced, ['s1-1-n', 's1-2-n']);
    expect(plan.clampedMainClips).toEqual([]);
    expect(plan.occlusionRelaxedMainClipIds).toEqual(['s1-2-v']);
  });

  it.each([
    {
      name: '叠加只部分覆盖主画区间',
      overlay: principleOverlay('ov-partial', '部分覆盖', 0, 12, {
        templateId: 'principle_timeline_bars',
      }),
    },
    {
      name: '叠加 transform.opacity = 0.8（半透明）',
      overlay: principleOverlay('ov-translucent', '半透明', 0, 23.88, {
        templateId: 'principle_timeline_bars',
        transform: {
          x: 0,
          y: 0,
          width: 1,
          height: 1,
          rotationDegrees: 0,
          opacity: 0.8,
          blendMode: 'normal',
          fit: 'contain',
        },
      }),
    },
    {
      name: '叠加缩小（width = 0.5）',
      overlay: principleOverlay('ov-small', '缩小', 0, 23.88, {
        templateId: 'principle_timeline_bars',
        transform: {
          x: 0,
          y: 0,
          width: 0.5,
          height: 1,
          rotationDegrees: 0,
          opacity: 1,
          blendMode: 'normal',
          fit: 'contain',
        },
      }),
    },
    {
      name: '叠加 aspectOverrides["9:16"] 缩小（竖屏未完全遮挡）',
      overlay: principleOverlay('ov-portrait-small', '竖屏缩小', 0, 23.88, {
        templateId: 'principle_timeline_bars',
        aspectOverrides: { '9:16': { width: 0.8, x: 0.1 } },
      }),
    },
    {
      name: '舞台模板叠加（canvas_chapter_title）',
      overlay: principleOverlay('ov-stage', '舞台片头', 0, 23.88, {
        templateId: 'canvas_chapter_title',
      }),
    },
    {
      name: '无 templateId 的旧版/手写 custom_scene 叠加',
      overlay: principleOverlay('ov-no-tpl-id', '手写画面', 0, 23.88, {}),
    },
  ])('反例：$name 时主画仍保持原语动画钳位', ({ overlay }) => {
    const before = buildRealActStructureWork([overlay]);
    const { voiced } = applyVoiceRipple(before, [['s1-2-n', sec(3.84)]]);
    const plan = planVisualSyncToNarration(before, voiced, ['s1-2-n']);
    expect(plan.occlusionRelaxedMainClipIds).toEqual([]);
    expect(plan.clampedMainClips).toEqual([
      expect.objectContaining({
        clipId: 's1-2-v',
        title: '第一幕 · 镜2 显存带宽',
        unappliedSeconds: 2.5,
        reason: expect.stringContaining('原语动画'),
      }),
    ]);
  });

  it('被遮挡主画带转场或被跨片段挂靠节点时，转场与节点结构下限仍生效', () => {
    const mainWithCue = {
      ...titledPrimitiveWithAction('m1', '带节点主画', 0, 8, 7.0),
      cues: [{ id: 'cue-mid', label: '中段挂靠点', atTick: sec(4.5) }],
    };
    const anchoredBadge = {
      ...shot('badge', 0, sec(1)),
      anchor: { targetClipId: 'm1', cueId: 'cue-mid', offsetTicks: 0 },
    };
    const mainWithTransition = titledPrimitiveWithAction('m2', '带转场主画', 8, 16, 7.0);
    const mainNext = titledPrimitiveWithAction('m3', '后继主画', 14, 20, 2.0);
    const before = WorkDocumentSchema.parse({
      ...work(),
      transitions: [
        {
          id: 'tr-m2-m3',
          fromClipId: 'm2',
          toClipId: 'm3',
          kind: 'fade',
          durationTicks: sec(2.0),
        },
      ],
      tracks: [
        track('main', 'main', mainWithCue, mainWithTransition, mainNext),
        track(
          'voice',
          'voice',
          voice('v1', sec(0), sec(7.5)),
          voice('v2', sec(8), sec(15.5)),
          voice('v3', sec(15.5), sec(19.5)),
        ),
        track(
          'overlay',
          'overlay',
          principleOverlay('ov-all', '整段原理覆盖', 0, 20, {
            templateId: 'principle_matrix_grid',
          }),
          anchoredBadge,
        ),
      ],
    });
    // m1 期望缩到 2.5s（低于 cue 4.5s、远低于动画 7.0s）；m2 期望缩到 1.5s（低于转场 2.0s、远低于动画 7.0s）
    const { voiced } = applyVoiceRipple(before, [
      ['v1', sec(2.0)],
      ['v2', sec(1.0)],
    ]);
    const plan = planVisualSyncToNarration(before, voiced, ['v1', 'v2']);

    // 两者都因遮挡放开了 7.0s 动画下限而比原先多收缩了，但仍分别停在 cue(4.5s) 与转场(2.0s) 结构下限处
    expect(plan.occlusionRelaxedMainClipIds).toEqual(['m1', 'm2']);
    expect(plan.clampedMainClips).toEqual([
      expect.objectContaining({
        clipId: 'm1',
        title: '带节点主画',
        reason: expect.stringContaining('挂靠节点'),
      }),
      expect.objectContaining({
        clipId: 'm2',
        title: '带转场主画',
        reason: expect.stringContaining('转场'),
      }),
    ]);
    const after = plan.commands.reduce(
      (draft, command) => executeWorkCommand(draft, command, { source: 'agent' }),
      voiced,
    );
    const ranges = allRanges(after);
    expect(ranges['m1']).toEqual([sec(0), sec(4.5) + 1]);
    expect(ranges['m2']).toEqual([sec(4.5) + 1, sec(6.5) + 2]);
    expect(ranges['m3']).toEqual([sec(4.5) + 2, sec(10.5) + 2]);
    expect(after.transitions).toEqual(before.transitions);
  });
});
