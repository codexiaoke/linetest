import { describe, expect, it } from 'vitest';
import {
  compileCustomSceneModule,
  createDeterministicRng,
  evalFrame,
  inspectFrameLayout,
  MOTION_TOOLKIT,
  prepareWorkScenes,
} from '@linetest/scene-runtime';
import {
  PRINCIPLE_TEMPLATE_IDS,
  validatePrincipleTemplateProps,
  type CustomScene,
  type PrincipleTemplateId,
  type WorkDocument,
} from '@linetest/contracts';
import { resolveTimeline } from '@linetest/core';
import { transpileCustomSceneSource } from '../../../infra/media/custom-scene-compiler.js';
import { coreDomain } from '../../../infra/ports.js';
import {
  buildPrincipleTemplate,
  computePrincipleLayout,
  PRINCIPLE_SUBTITLE_GAP_PX,
  resolvePrincipleStageAtTime,
} from '../principle/principle-templates.js';
import { buildSceneTemplate } from '../stage/scene-templates.js';
import { createRecordingCanvas2D, DARK_THEME } from './principle-test-harness.js';

function buildTemplateAndVoiceWork(spec: {
  readonly aspectRatio: '16:9' | '9:16';
  readonly subtitleStyle: 'cinema' | 'pill' | 'bar';
  readonly trackKind: 'main' | 'overlay';
  readonly templateId: PrincipleTemplateId;
  readonly scenePath: string;
  readonly props: CustomScene['props'];
  readonly endTick: number;
  readonly subtitleText: string;
}): WorkDocument {
  const baseWork = coreDomain.create('字幕净空检查', spec.aspectRatio);
  return {
    ...baseWork,
    visualTheme: { ...DARK_THEME, subtitleStyle: spec.subtitleStyle },
    tracks: [
      {
        id: `track-${spec.trackKind}`,
        kind: spec.trackKind,
        title: spec.trackKind,
        clips: [
          {
            id: `clip-${spec.templateId}`,
            title: spec.templateId,
            activeTakeId: 'original',
            takes: [
              {
                id: 'original',
                label: spec.templateId,
                payload: {
                  kind: 'custom_scene',
                  path: spec.scenePath,
                  runtime: 'canvas2d',
                  props: spec.props,
                },
              },
            ],
            range: { startTick: 0, endTick: spec.endTick },
            cues: [],
            effects: [],
            aspectOverrides: {},
            locks: { locked: false, elementIds: [] },
            provenance: [],
          },
        ],
      },
      {
        id: 'track-voice',
        kind: 'voice',
        title: '旁白',
        clips: [
          {
            id: 'clip-sub-2line',
            title: '双行字幕',
            activeTakeId: 'v1',
            takes: [
              {
                id: 'v1',
                label: 'v1',
                payload: { kind: 'narration', text: spec.subtitleText, words: [] },
              },
            ],
            range: { startTick: 0, endTick: spec.endTick },
            cues: [],
            effects: [],
            aspectOverrides: {},
            locks: { locked: false, elementIds: [] },
            provenance: [],
          },
        ],
      },
    ],
  };
}

async function assertTemplateSubtitleClearance(
  vp: {
    readonly aspectRatio: '16:9' | '9:16';
    readonly widthPx: number;
    readonly heightPx: number;
  },
  subtitleStyle: 'cinema' | 'pill' | 'bar',
  templateId: PrincipleTemplateId,
) {
  const layout = computePrincipleLayout(vp.widthPx, vp.heightPx);
  const safeBottom = layout.safe.y + layout.safe.height;
  const built = buildPrincipleTemplate(templateId);
  const scenePath = `scenes/${templateId}.ts`;
  const transpiled = transpileCustomSceneSource(built.code, scenePath, 'canvas2d');

  for (const trackKind of ['main', 'overlay'] as const) {
    const work = buildTemplateAndVoiceWork({
      aspectRatio: vp.aspectRatio,
      subtitleStyle,
      trackKind,
      templateId,
      scenePath,
      props: built.defaultProps,
      endTick: 360_000,
      subtitleText: '这是第一行竖屏与横屏通用字幕\n这是第二行用来测试安全区净空',
    });
    const prepared = await prepareWorkScenes(work, resolveTimeline(work));
    const frame = evalFrame(prepared, 60, vp, {}, { [scenePath]: transpiled });
    const subEl = frame.layers.find((l) => l.trackKind === 'voice')?.elements[0];
    expect(subEl).toBeDefined();
    if (subEl) {
      expect(safeBottom).toBeLessThanOrEqual(
        subEl.box.y - PRINCIPLE_SUBTITLE_GAP_PX * layout.unit + 0.5,
      );
    }
    expect(
      inspectFrameLayout(frame),
      `${vp.aspectRatio}/${subtitleStyle}/${templateId}/${trackKind}`,
    ).toEqual([]);
  }
}

describe('原理模板字幕净空审计与多阶段 stages 过渡', () => {
  it('字幕净空锁定：任意字幕样式 2 行时，模板 safe 区下沿均在真实字幕上沿之上至少留出规定间距，且 6 套模板主/叠加轨均零误报', async () => {
    const viewports = [
      { aspectRatio: '16:9' as const, widthPx: 1920, heightPx: 1080 },
      { aspectRatio: '9:16' as const, widthPx: 1080, heightPx: 1920 },
    ];
    for (const vp of viewports) {
      for (const subtitleStyle of ['cinema', 'pill', 'bar'] as const) {
        for (const templateId of PRINCIPLE_TEMPLATE_IDS) {
          await assertTemplateSubtitleClearance(vp, subtitleStyle, templateId);
        }
      }
    }
  });

  it('叠加轨全画幅不透明原理模板覆盖主画轨原语 subject 时不再误报前景遮挡', async () => {
    const built = buildSceneTemplate('principle_param_sweep');
    const transpiled = transpileCustomSceneSource(
      built.code,
      'scenes/principle_param_sweep.ts',
      'canvas2d',
    );
    const baseWork = coreDomain.create('叠加原理模板遮蔽主轨原语检查', '9:16');
    const work: WorkDocument = {
      ...baseWork,
      visualTheme: { ...DARK_THEME, subtitleStyle: 'cinema' },
      tracks: [
        {
          id: 't-main',
          kind: 'main',
          title: '主画面',
          clips: [
            {
              id: 'clip-main-prim',
              title: '旧主画卡片',
              activeTakeId: 'take-1',
              takes: [
                {
                  id: 'take-1',
                  label: '旧主画卡片',
                  payload: {
                    kind: 'primitive_scene',
                    objects: [
                      {
                        id: 'subject',
                        kind: 'callout_card',
                        title: '旧卡片标题',
                        body: '已被上层全屏原理模板盖住',
                      },
                    ],
                    actions: [],
                  },
                },
              ],
              range: { startTick: 0, endTick: 360_000 },
              cues: [],
              effects: [],
              aspectOverrides: {},
              locks: { locked: false, elementIds: [] },
              provenance: [],
            },
          ],
        },
        {
          id: 't-overlay',
          kind: 'overlay',
          title: '叠加轨',
          clips: [
            {
              id: 'clip-ov-tpl',
              title: built.meta.label,
              activeTakeId: 'take-1',
              takes: [
                {
                  id: 'take-1',
                  label: built.meta.label,
                  payload: {
                    kind: 'custom_scene',
                    path: 'scenes/principle_param_sweep.ts',
                    runtime: 'canvas2d',
                    props: built.defaultProps,
                  },
                },
              ],
              range: { startTick: 0, endTick: 360_000 },
              cues: [],
              effects: [],
              aspectOverrides: {},
              locks: { locked: false, elementIds: [] },
              provenance: [],
            },
          ],
        },
        {
          id: 't-voice',
          kind: 'voice',
          title: '旁白',
          clips: [
            {
              id: 'clip-voice',
              title: '竖屏旁白',
              activeTakeId: 'take-1',
              takes: [
                {
                  id: 'take-1',
                  label: '旁白',
                  payload: { kind: 'narration', text: '小模型每格一毫秒，', words: [] },
                },
              ],
              range: { startTick: 0, endTick: 360_000 },
              cues: [],
              effects: [],
              aspectOverrides: {},
              locks: { locked: false, elementIds: [] },
              provenance: [],
            },
          ],
        },
      ],
    };
    const prepared = await prepareWorkScenes(work, resolveTimeline(work));
    const frame = evalFrame(
      prepared,
      60,
      { aspectRatio: '9:16', widthPx: 1080, heightPx: 1920 },
      {},
      { 'scenes/principle_param_sweep.ts': transpiled },
    );
    expect(inspectFrameLayout(frame)).toEqual([]);
  });

  it('多阶段 stages：严格校验（含阶段序号中文报错与最多 8 阶段）、时间选择、阶段局部 beats、0.3s dip 过渡无叠影与乱序确定性', async () => {
    const stageA = {
      title: '阶段一：接受低估词阴',
      categories: ['晴', '阴'],
      series: [
        { label: '大模型 p', values: [0.3, 0.7] },
        { label: '草稿 q', values: [0.6, 0.4] },
      ],
      mode: 'bars' as const,
      highlight: { category: '阴', note: '直接全收阴' },
      beats: [0.2, 1.0, 2.0],
    };
    const stageB = {
      title: '阶段二：高估晴 50%',
      categories: ['晴', '阴'],
      series: [
        { label: '大模型 p', values: [0.3, 0.7] },
        { label: '草稿 q', values: [0.6, 0.4] },
      ],
      mode: 'bars' as const,
      highlight: { category: '晴', note: '按 p/q = 50% 接受晴' },
      beats: [0.2, 1.0, 2.5],
    };
    const stageC = {
      title: '阶段三：正残差归一化',
      categories: ['晴', '阴'],
      series: [
        { label: '大模型 p', values: [0.3, 0.7] },
        { label: '草稿 q', values: [0.6, 0.4] },
      ],
      mode: 'bars' as const,
      residual: { label: '补采分布', show: true },
      beats: [0.2, 0.8, 1.6, 2.8],
    };

    const validStages = {
      stages: [
        { at: 0, props: stageA },
        { at: 6, props: stageB },
        { at: 12, props: stageC },
      ],
    };
    expect(validatePrincipleTemplateProps('principle_distribution_compare', validStages).ok).toBe(
      true,
    );

    const badStageProps = validatePrincipleTemplateProps('principle_distribution_compare', {
      stages: [
        { at: 0, props: stageA },
        { at: 6, props: { ...stageB, series: [{ label: '大模型 p', values: [0.3, 0.3] }] } },
      ],
    });
    expect(badStageProps.ok).toBe(false);
    if (!badStageProps.ok) {
      expect(badStageProps.message).toContain('第 2 阶段');
      expect(badStageProps.message).toMatch(/概率之和/);
    }

    const badOrder = validatePrincipleTemplateProps('principle_distribution_compare', {
      stages: [
        { at: 0, props: stageA },
        { at: 6, props: stageB },
        { at: 6, props: stageC },
      ],
    });
    expect(badOrder.ok).toBe(false);
    if (!badOrder.ok) {
      expect(badOrder.message).toContain('第 3 阶段');
      expect(badOrder.message).toContain('严格大于');
    }

    const tooMany = validatePrincipleTemplateProps('principle_distribution_compare', {
      stages: Array.from({ length: 9 }, (_, i) => ({ at: i * 2, props: stageA })),
    });
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) expect(tooMany.message).toContain('最多允许 8 个阶段');

    const stStart = resolvePrincipleStageAtTime(validStages.stages, 2.0, 18);
    expect(stStart).toMatchObject({ activeIndex: 0, visibleIndex: 0, phase: 'steady', alpha: 1 });
    expect(stStart.activeLocalTimeSec).toBeCloseTo(2.0, 6);

    const stFadeOut = resolvePrincipleStageAtTime(validStages.stages, 6.066, 18);
    expect(stFadeOut).toMatchObject({ activeIndex: 1, visibleIndex: 0, phase: 'fade_out' });
    expect(stFadeOut.alpha).toBeGreaterThan(0.4);
    expect(stFadeOut.alpha).toBeLessThan(0.6);

    expect(resolvePrincipleStageAtTime(validStages.stages, 6.15, 18)).toMatchObject({
      activeIndex: 1,
      visibleIndex: null,
      phase: 'dip_floor',
      alpha: 0,
    });

    const stFadeIn = resolvePrincipleStageAtTime(validStages.stages, 6.234, 18);
    expect(stFadeIn).toMatchObject({ activeIndex: 1, visibleIndex: 1, phase: 'fade_in' });
    expect(stFadeIn.alpha).toBeGreaterThan(0.4);
    expect(stFadeIn.alpha).toBeLessThan(0.6);

    const stAfter = resolvePrincipleStageAtTime(validStages.stages, 8.8, 18);
    expect(stAfter).toMatchObject({ activeIndex: 1, visibleIndex: 1, phase: 'steady', alpha: 1 });
    expect(stAfter.activeLocalTimeSec).toBeCloseTo(2.8, 6);

    const built = buildPrincipleTemplate('principle_distribution_compare', validStages);
    const transpiled = transpileCustomSceneSource(built.code, 'scenes/staged_dist.ts', 'canvas2d');
    const mod = compileCustomSceneModule(transpiled, 'canvas2d');
    const fps = { numerator: 30, denominator: 1 };
    const totalFrames = 540;
    const buildCtxBase = (localFrame: number) => ({
      frameIndex: localFrame,
      localFrame,
      totalFrames,
      progress: localFrame / (totalFrames - 1),
      timeSec: localFrame / 30,
      width: 1920,
      height: 1080,
      fps,
      theme: DARK_THEME,
      props: built.defaultProps,
      motion: MOTION_TOOLKIT,
      rand: createDeterministicRng(`staged:${localFrame}`),
      assets: {},
    });
    const runFrame = (localFrame: number) => {
      const recorder = createRecordingCanvas2D();
      mod.renderFrame({
        ...buildCtxBase(localFrame),
        ctx2d: recorder.ctx2d,
        clear: (color?: string) => {
          recorder.ctx2d.clearRect(0, 0, 1920, 1080);
          if (color) {
            recorder.ctx2d.fillStyle = color;
            recorder.ctx2d.fillRect(0, 0, 1920, 1080);
          }
        },
        drawIcon: () => {},
        icons: [],
      });
      return { trace: JSON.stringify(recorder.ops), ops: recorder.ops, texts: recorder.texts };
    };
    const measureAt = (localFrame: number) =>
      (mod.measureElements?.(buildCtxBase(localFrame)) as
        readonly { readonly id: string }[] | undefined) ?? [];

    const f1 = runFrame(90);
    expect(f1.texts.join(' ')).toContain('阶段一：接受低估词阴');
    expect(f1.texts.join(' ')).toContain('直接全收阴');
    expect(f1.texts.join(' ')).not.toContain('阶段二：高估晴 50%');

    for (let f = 178; f <= 192; f += 1) {
      const joined = runFrame(f).texts.join(' ');
      expect(
        joined.includes('阶段一：接受低估词阴') && joined.includes('阶段二：高估晴 50%'),
        `F${f} 不得同时绘制阶段一与阶段二`,
      ).toBe(false);
    }
    for (let f = 358; f <= 372; f += 1) {
      const joined = runFrame(f).texts.join(' ');
      expect(
        joined.includes('阶段二：高估晴 50%') && joined.includes('阶段三：正残差归一化'),
        `F${f} 不得同时绘制阶段二与阶段三`,
      ).toBe(false);
    }

    const fFadeOut = runFrame(182);
    expect(fFadeOut.texts.join(' ')).toContain('阶段一：接受低估词阴');
    expect(fFadeOut.texts.join(' ')).not.toContain('阶段二：高估晴 50%');
    expect(measureAt(182).map((el) => el.id)).toEqual([
      'principle_backdrop',
      'principle_stage_0_header',
      'principle_stage_0_main',
    ]);

    const fDipFloor = runFrame(184);
    expect(fDipFloor.texts).toEqual([]);
    expect(fDipFloor.ops.some((entry) => entry.op === 'fillRect')).toBe(true);
    expect(measureAt(184).map((el) => el.id)).toEqual(['principle_backdrop']);

    const fFadeIn = runFrame(187);
    expect(fFadeIn.texts.join(' ')).toContain('阶段二：高估晴 50%');
    expect(fFadeIn.texts.join(' ')).not.toContain('阶段一：接受低估词阴');
    expect(measureAt(187).map((el) => el.id)).toEqual([
      'principle_backdrop',
      'principle_stage_1_header',
      'principle_stage_1_main',
    ]);

    const overlayStagedWork = {
      ...buildTemplateAndVoiceWork({
        aspectRatio: '16:9',
        subtitleStyle: 'cinema',
        trackKind: 'overlay',
        templateId: 'principle_distribution_compare',
        scenePath: 'scenes/staged_dist.ts',
        props: built.defaultProps,
        endTick: 1_080_000,
        subtitleText: '这是第一行双行字幕测试\n这是第二行验证谷底无误报',
      }),
      fps,
    };
    const preparedStaged = await prepareWorkScenes(
      overlayStagedWork,
      resolveTimeline(overlayStagedWork),
    );
    for (const checkFrame of [182, 184, 187]) {
      const evaluated = evalFrame(
        preparedStaged,
        checkFrame,
        { aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 },
        {},
        { 'scenes/staged_dist.ts': transpiled },
      );
      expect(inspectFrameLayout(evaluated), `叠加轨 F${checkFrame} 质检零误报`).toEqual([]);
    }

    const f2BeforeHl = runFrame(225);
    expect(f2BeforeHl.texts.join(' ')).toContain('阶段二：高估晴 50%');
    expect(f2BeforeHl.texts.join(' ')).not.toContain('按 p/q = 50% 接受晴');
    expect(runFrame(270).texts.join(' ')).toContain('按 p/q = 50% 接受晴');

    const f3 = runFrame(450);
    expect(f3.texts.join(' ')).toContain('阶段三：正残差归一化');
    expect(runFrame(187).trace).toBe(fFadeIn.trace);
    expect(runFrame(184).trace).toBe(fDipFloor.trace);
    expect(runFrame(182).trace).toBe(fFadeOut.trace);
    expect(runFrame(90).trace).toBe(f1.trace);
    expect(runFrame(450).trace).toBe(f3.trace);

    for (const id of PRINCIPLE_TEMPLATE_IDS as readonly PrincipleTemplateId[]) {
      const def = buildPrincipleTemplate(id).defaultProps;
      const check = validatePrincipleTemplateProps(id, {
        stages: [
          { at: 0, props: def },
          { at: 5, props: def },
        ],
      });
      expect(check.ok, id).toBe(true);
    }
  });
});
