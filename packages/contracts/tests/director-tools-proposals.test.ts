import { expect, it } from 'vitest';
import {
  AutoEditBranches,
  CustomSceneSchema,
  ExportPreflightIssueSchema,
  formatSceneTemplateHeader,
  parseSceneTemplateHeader,
  ProposedCommandSchema,
  SCENE_TEMPLATE_RUNTIME_VERSION,
  SceneBranches,
  stripSceneTemplateHeader,
  VideoToolSchemas,
} from '../src/index.js';
import { asset, card, clip } from './fixtures.js';

it('智能体不能借新增片段设置定稿锁或指定素材授权状态', () => {
  const command = { type: 'add_clip', trackId: 'voiceover', clip };
  expect(ProposedCommandSchema.parse(command)).toEqual(command);
  for (const locks of [
    { locked: true, elementIds: [] },
    { locked: false, elementIds: ['element'] },
  ])
    expect(() => ProposedCommandSchema.parse({ ...command, clip: { ...clip, locks } })).toThrow(
      '智能体不能设置定稿锁',
    );
  const provenance = [
    { id: 'source', source: { kind: 'asset', assetId: asset.id }, licenseStatus: 'owned' },
  ];
  expect(() => ProposedCommandSchema.parse({ ...command, clip: { ...clip, provenance } })).toThrow(
    '智能体不得指定素材授权状态',
  );
});

it('口播精剪校验推近比例与选句，模板允许锚点插入并排斥原位替换', () => {
  const cut = AutoEditBranches.talking_head_cut.input;
  const input = {
    summary: '精剪',
    assetId: 'video',
    selectedSegmentIndices: [1],
    supersedesCardId: 'old',
  };
  expect(cut.parse(input)).toEqual(input);
  for (const invalid of [
    { punchInScale: 1.21 },
    { punchInScale: 1.02 },
    { startTick: -1 },
    { selectedSegmentIndices: [1.5] },
  ])
    expect(cut.safeParse({ ...input, ...invalid }).success).toBe(false);
  const template = SceneBranches.template.input;
  const anchored = {
    summary: '词上插入',
    templateId: 'canvas_blueprint_orbit',
    anchor: { targetClipId: 'n', cueId: 'word', offsetTicks: -100 },
  };
  expect(template.parse(anchored)).toEqual(anchored);
  expect(template.safeParse({ ...anchored, startTick: 0 }).success).toBe(true);
  expect(template.safeParse({ ...anchored, clipId: 'other' }).success).toBe(false);
});

it('全部 propose_* 工具均接受可选 supersedesCardId，withdraw_change_card 校验卡号和撤回原因', () => {
  const proposeTools = Object.keys(VideoToolSchemas).filter((name) => name.startsWith('propose_'));
  expect(proposeTools).toHaveLength(5);
  expect(Object.keys(VideoToolSchemas)).toHaveLength(18);
  expect(
    VideoToolSchemas.propose_timeline_edit.input.parse({
      summary: '替换旧卡',
      commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
      supersedesCardId: '84152d98',
    }).supersedesCardId,
  ).toBe('84152d98');
  expect(
    AutoEditBranches.portrait_reflow.input.parse({
      supersedesCardId: '#84152d98',
    }).supersedesCardId,
  ).toBe('#84152d98');
  expect(
    AutoEditBranches.silent_pacing.input.parse({
      supersedesCardId: '84152d98-1111-4000-8000-000000000001',
    }).supersedesCardId,
  ).toBe('84152d98-1111-4000-8000-000000000001');

  const withdraw = VideoToolSchemas.withdraw_change_card;
  expect(withdraw.input.parse({ cardId: '84152d98', reason: ' 改用新分镜方案 ' })).toEqual({
    cardId: '84152d98',
    reason: '改用新分镜方案',
  });
  expect(withdraw.input.safeParse({ cardId: '84152d98', reason: '   ' }).success).toBe(false);
  expect(withdraw.input.safeParse({ cardId: '', reason: '作废' }).success).toBe(false);
  expect(
    withdraw.output.parse({
      cardId: '84152d98-1111-4000-8000-000000000001',
      shortId: '#84152d98',
      status: 'withdrawn',
      reason: '作废',
    }).status,
  ).toBe('withdrawn');
});

it('propose_scene(template) 校验插入与原位替换参数及互斥中文报错', () => {
  const schema = SceneBranches.template.input;

  // 合法插入（主画或叠加轨）
  expect(
    schema.safeParse({
      summary: '在叠加轨插入蓝图舞台',
      templateId: 'canvas_blueprint_orbit',
      startTick: 60_000,
      trackId: 'overlay',
      clipTitle: '叠加蓝图',
      durationTicks: 180_000,
      takeId: 'overlay-v1',
      takeLabel: '叠加蓝图首版',
    }).success,
  ).toBe(true);

  // 合法原位替换（舞台模板与原理模板）
  expect(
    schema.safeParse({
      summary: '原位替换为公式模板',
      clipId: 'scene-2',
      templateId: 'principle_formula_stage',
      takeId: 'tpl-formula-1',
      takeLabel: '公式推演版',
      supersedesCardId: '84152d98',
      props: {
        title: '投机解码接受率',
        terms: [{ text: 'min(1, p(x) ÷ q(x))', note: '上限 100%', tone: 'accent' }],
        beats: [0.2, 1.4],
      },
    }).success,
  ).toBe(true);

  // 既未传 clipId 也未传 startTick -> 中文报错指明两种目标
  const missingTarget = schema.safeParse({
    summary: '缺少目标',
    templateId: 'canvas_blueprint_orbit',
  });
  expect(missingTarget.success).toBe(false);
  if (!missingTarget.success) {
    const msg = missingTarget.error.issues.map((i) => i.message).join('；');
    expect(msg).toContain('startTick');
    expect(msg).toContain('clipId');
  }

  // clipId 与 startTick / trackId / clipTitle / durationTicks 互斥
  for (const [field, extra] of [
    ['startTick', { startTick: 0 }],
    ['trackId', { trackId: 'main' }],
    ['clipTitle', { clipTitle: '标题' }],
    ['durationTicks', { durationTicks: 120_000 }],
  ] as const) {
    const conflict = schema.safeParse({
      summary: '互斥参数',
      clipId: 'scene-1',
      templateId: 'canvas_blueprint_orbit',
      ...extra,
    });
    expect(conflict.success).toBe(false);
    if (!conflict.success) {
      const msg = conflict.error.issues.map((i) => i.message).join('；');
      expect(msg).toContain('clipId');
      expect(msg).toContain(field);
    }
  }

  // 原位替换原理模板时同样严格校验 props
  const badPrincipleReplace = schema.safeParse({
    summary: '原理参数缺失',
    clipId: 'scene-2',
    templateId: 'principle_formula_stage',
    props: { title: '只有标题' },
  });
  expect(badPrincipleReplace.success).toBe(false);
  if (!badPrincipleReplace.success) {
    const msg = badPrincipleReplace.error.issues.map((i) => i.message).join('；');
    expect(msg).toContain('terms');
  }
});

it('模板版本标记、CustomSceneSchema.templateId 与 propose_scene(refresh_templates) 契约向后兼容', () => {
  expect(SCENE_TEMPLATE_RUNTIME_VERSION).toBeGreaterThanOrEqual(2);
  const header = formatSceneTemplateHeader('principle_matrix_grid');
  expect(header).toBe(
    `// @linetest-template principle_matrix_grid@${SCENE_TEMPLATE_RUNTIME_VERSION}`,
  );
  expect(parseSceneTemplateHeader(`${header}\nexport function renderFrame() {}`)).toEqual({
    templateId: 'principle_matrix_grid',
    runtimeVersion: SCENE_TEMPLATE_RUNTIME_VERSION,
  });
  expect(
    parseSceneTemplateHeader('\uFEFF// @linetest-template canvas_chapter_title@1\r\ncode'),
  ).toEqual({
    templateId: 'canvas_chapter_title',
    runtimeVersion: 1,
  });
  expect(parseSceneTemplateHeader('export function renderFrame() {}')).toBeNull();
  expect(parseSceneTemplateHeader('// @linetest-template principle_matrix_grid@0\n')).toBeNull();
  expect(stripSceneTemplateHeader(`${header}\nconst x = 1;\n`)).toBe('const x = 1;\n');
  expect(stripSceneTemplateHeader('const x = 1;\n')).toBe('const x = 1;\n');

  // 旧作品缺少 templateId 仍可通过 CustomSceneSchema；新作品允许记录合法 templateId
  expect(
    CustomSceneSchema.parse({
      kind: 'custom_scene',
      path: 'scenes/legacy.ts',
      runtime: 'canvas2d',
      props: {},
    }).templateId,
  ).toBeUndefined();
  expect(
    CustomSceneSchema.parse({
      kind: 'custom_scene',
      path: 'scenes/principle_matrix_grid-1.ts',
      runtime: 'canvas2d',
      templateId: 'principle_matrix_grid',
      props: {},
    }).templateId,
  ).toBe('principle_matrix_grid');

  expect(
    ExportPreflightIssueSchema.parse({
      severity: 'warning',
      category: 'outdated_template',
      message: '2 个模板可刷新',
    }).category,
  ).toBe('outdated_template');

  const refresh = SceneBranches.refresh_templates;
  expect(refresh.input.parse({})).toEqual({});
  expect(
    refresh.input.parse({
      summary: '刷新落后模板',
      clipIds: ['clip-3', 'clip-6'],
      supersedesCardId: '84152d98',
    }),
  ).toEqual({
    summary: '刷新落后模板',
    clipIds: ['clip-3', 'clip-6'],
    supersedesCardId: '84152d98',
  });
  expect(refresh.input.safeParse({ clipIds: [] }).success).toBe(false);
});

it('Vlog 蒙太奇保留音乐默认值、互斥约束和修改卡摘要契约', () => {
  const { input, output } = AutoEditBranches.vlog_montage;
  const value = {
    summary: ' 海边剪辑 ',
    clips: [{ assetId: 'shore' }],
    supersedesCardId: '#12345678',
  };
  expect(input.parse(value)).toMatchObject({
    ...value,
    summary: '海边剪辑',
    bgmPresetId: 'coastal_breeze',
  });
  expect(input.parse({ ...value, bgmAssetId: 'music' }).bgmPresetId).toBeUndefined();
  expect(input.parse({ ...value, bgmPresetId: null }).bgmPresetId).toBeNull();
  for (const invalid of [
    { summary: ' ' },
    { summary: '字'.repeat(201) },
    { bgmAssetId: 'music', bgmPresetId: 'coastal_breeze' },
  ])
    expect(input.safeParse({ ...value, ...invalid }).success).toBe(false);
  const range = { startTick: 0, endTick: 60000 };
  const preview = {
    card,
    clipCount: 1,
    totalDurationTicks: 60000,
    ...range,
    bpm: 120,
    beatSynced: true,
    colorGrade: 'coastal_film',
    transitionCount: 0,
    overlayCount: 0,
    bgmLabel: '海风',
    ambienceEnabled: true,
    clips: [
      {
        index: 0,
        assetId: 'shore',
        title: '潮汐',
        role: 'establish',
        sourceRange: range,
        timelineRange: range,
        speed: 1,
        colorGrade: 'coastal_film',
        gentleZoom: true,
        transitionKind: null,
      },
    ],
  };
  expect(output.parse(preview)).toMatchObject(preview);
  for (const invalid of [
    { card: undefined },
    { card: { ...card, status: 'rejected' } },
    { clipCount: 0 },
    { path: '/private/source' },
  ])
    expect(output.safeParse({ ...preview, ...invalid }).success).toBe(false);
});

it('导演精剪只接受一个落点，允许按原片身份生成替换卡', () => {
  const input = VideoToolSchemas.propose_auto_edit.input;
  const base = { kind: 'talking_head_cut', assetId: 'video', summary: '精剪' };
  expect(input.parse({ ...base, replaceClipId: 'original' })).toEqual({
    ...base,
    replaceClipId: 'original',
  });
  expect(() => input.parse({ ...base, replaceClipId: 'original', startTick: 0 })).toThrow(
    '替换原片时不能再指定 startTick',
  );
});
