import { expect, it } from 'vitest';
import {
  SceneSource,
  SceneBranches,
  PreviewBranches,
  ExportBranches,
  AutoEditBranches,
  AssetInventory,
  CustomSceneSchema,
  BatchNarration,
  ExportPreflightIssueSchema,
  formatSceneTemplateHeader,
  parseSceneTemplateHeader,
  ProposedCommandSchema,
  SCENE_TEMPLATE_RUNTIME_VERSION,
  stripSceneTemplateHeader,
  VideoToolSchemas,
  WorkCommandSchema,
} from '../src/index.js';
import { asset, card, clip, work } from './fixtures.js';

const audioMix = { duckingEnabled: false, duckingGainDb: -8 };
const rule = { id: 'cache', term: 'Cache', reading: '缓存' };

it('作品大纲保留轨道与片段摘要，并按作品契约交付画幅、帧率、时长和配置', () => {
  const { output } = VideoToolSchemas.get_work_outline;
  const { aspectRatio, fps, visualTheme } = work;
  const outline = {
    workId: work.metadata.id,
    title: work.metadata.title,
    tracks: [
      {
        id: 'voiceover',
        kind: 'voice',
        title: '旁白',
        clips: [{ id: clip.id, title: clip.title, range: clip.range, locked: true }],
      },
    ],
    aspectRatio,
    fps,
    totalDurationTicks: clip.range.endTick,
    visualTheme,
  };
  expect(output.parse(outline)).toEqual({
    ...outline,
    cuts: [],
    variables: [],
    pronunciationDict: [],
    pendingCardCount: 0,
  });
  const cuts = [{ id: 'short', title: '回顾', segmentCount: 2, totalDurationTicks: 30000 }];
  const configured = {
    ...outline,
    cuts,
    variables: [{ id: 'price', label: '售价', value: 199, clipIds: [clip.id] }],
    audioMix,
    pronunciationDict: [rule],
    pendingCardCount: 1,
  };
  expect(output.parse(configured)).toEqual(configured);
  for (const invalid of [
    { aspectRatio: '1:1' },
    { fps: { numerator: 24, denominator: 0 } },
    { totalDurationTicks: -1 },
    { totalDurationTicks: 0.5 },
    { visualTheme: { ...visualTheme, accent: 'blue' } },
    { audioMix: { duckingEnabled: true, duckingGainDb: -25 } },
    { pronunciationDict: [{ ...rule, reading: ' ' }] },
    { pendingCardCount: -1 },
    { pendingCardCount: 0.5 },
  ])
    expect(output.safeParse({ ...outline, ...invalid }).success).toBe(false);
});

it('导演清单只接受归档相对路径或标明外部的文件名，拒绝本地文件 URL', () => {
  const record = AssetInventory.output.shape.assets.element;
  const external = { kind: 'external', path: '原片.mp4', external: true };
  expect(record.parse({ ...asset, location: external }).location).toEqual(external);
  for (const path of ['/Users/test/原片.mp4', 'C:\\Users\\test\\原片.mp4', 'assets/原片.mp4']) {
    expect(record.safeParse({ ...asset, location: { ...external, path } }).success).toBe(false);
  }
  expect(
    record.safeParse({ ...asset, location: { kind: 'external', path: '原片.mp4' } }).success,
  ).toBe(false);
  expect(record.safeParse({ ...asset, sourceUrl: 'file:///Users/test/原片.mp4' }).success).toBe(
    false,
  );
});

it('素材列表默认返回空配置档清单，已配置时仅接受严格脱敏的摘要', () => {
  const { output } = AssetInventory;
  const legacy = {
    assets: [asset],
    speechEngine: { provider: 'system', label: '系统语音', configured: true },
  };
  expect(output.parse(legacy)).toEqual({
    ...legacy,
    speechProfiles: [],
    activeSpeechProfileId: null,
    mediaSources: [],
    generativePlugins: [],
  });

  const profile = {
    id: 'local-demo',
    name: '本地试听',
    driver: 'system_say',
    enabled: true,
    configured: true,
    hasSecret: false,
    supportsTimestamps: false,
  };
  const list = {
    ...legacy,
    activeSpeechProfileId: profile.id,
    speechProfiles: [profile],
    mediaSources: [],
    generativePlugins: [],
  };
  expect(output.parse(list)).toEqual(list);
  expect(output.safeParse({ ...list, activeSpeechProfileId: ' ' }).success).toBe(false);
  for (const secret of [
    { apiKey: 'synthetic' },
    { accessToken: 'synthetic' },
    { headers: { Authorization: 'synthetic' } },
    { bodyTemplate: 'synthetic' },
    { extra: { credentials: 'synthetic' } },
  ])
    expect(output.safeParse({ ...list, speechProfiles: [{ ...profile, ...secret }] }).success).toBe(
      false,
    );
});

it('抽帧可选待审卡 ID，字幕导出可选双语且保持原默认格式', () => {
  const frames = PreviewBranches.frames.input;
  const request = { frameIndices: [0, 5], aspectRatio: '9:16' };
  expect(frames.parse(request)).toEqual(request);
  expect(frames.parse({ ...request, cardId: card.cardId })).toEqual({
    ...request,
    cardId: card.cardId,
  });
  expect(frames.safeParse({ ...request, cardId: ' ' }).success).toBe(false);
  expect(frames.safeParse({ ...request, cardId: 1 }).success).toBe(false);

  const subtitles = ExportBranches.subtitles.input;
  expect(subtitles.parse({})).toEqual({ format: 'srt' });
  expect(subtitles.parse({ bilingual: true })).toEqual({ format: 'srt', bilingual: true });
  expect(subtitles.parse({ format: 'vtt', bilingual: false })).toEqual({
    format: 'vtt',
    bilingual: false,
  });
  expect(subtitles.safeParse({ bilingual: 'true' }).success).toBe(false);
});

it('自定义画面源码工具仅接受作品内正式和暂存的 TypeScript 画面路径', () => {
  const { input, output } = SceneSource;
  const source = 'export const props = {};';
  for (const path of ['scenes/章节/镜头.ts', 'scenes/.staging/镜头.take-b.tsx']) {
    expect(input.parse({ path })).toEqual({ path });
    expect(output.parse({ path, source })).toEqual({ path, source });
  }
  for (const path of [
    '/tmp/scenes/intro.ts',
    'assets/intro.ts',
    'scenes/intro.json',
    'scenes/../private.ts',
    'scenes/.staging/../../private.ts',
    'scenes/.hidden/private.ts',
    'scenes/%2e%2e/private.ts',
    'scenes/..\\private.ts',
  ]) {
    expect(input.safeParse({ path }).success).toBe(false);
    expect(output.safeParse({ path, source }).success).toBe(false);
  }
  expect(output.safeParse({ path: 'scenes/intro.ts', source: 1 }).success).toBe(false);
});

it('新建自定义画面只接受能写入暂存目录的 TypeScript 文件名', () => {
  const { input, output } = VideoToolSchemas.propose_custom_scene;
  const request = {
    summary: '绘制片头',
    takeId: 'intro-take',
    label: '片头',
    code: 'export function evalFrame() { return "<svg/>"; }',
  };
  for (const fileName of ['intro.ts', 'intro.take-b.tsx']) {
    expect(input.parse({ ...request, fileName }).fileName).toBe(fileName);
    expect(output.shape.stagingPath.parse(`scenes/.staging/${fileName}`)).toBe(
      `scenes/.staging/${fileName}`,
    );
  }
  for (const fileName of ['intro.js', 'intro.mjs', '.hidden.ts', 'con.ts']) {
    expect(input.safeParse({ ...request, fileName }).success).toBe(false);
    expect(output.shape.stagingPath.safeParse(`scenes/.staging/${fileName}`).success).toBe(false);
  }
});

it('素材重试与口播对齐严格校验开关、单片段目标和分支参数', () => {
  const inspect = VideoToolSchemas.inspect_asset.input;
  expect(inspect.parse({ assetId: 'a', retryAnalysis: true }).retryAnalysis).toBe(true);
  expect(inspect.safeParse({ assetId: 'a', retryAnalysis: 1 }).success).toBe(false);
  const align = VideoToolSchemas.propose_narration.input;
  const request = {
    mode: 'align',
    clipId: 'voice',
    detectSilences: true,
    supersedesCardId: '12345678',
  };
  expect(align.parse(request)).toEqual(request);
  for (const invalid of [
    { clipId: ' ' },
    { clipIds: ['voice'] },
    { detectSilences: 'true' },
    { text: '新词' },
    { pluginId: 'cloud' },
  ])
    expect(align.safeParse({ ...request, ...invalid }).success).toBe(false);
});

it('批量配音默认顺延并同步画面，按片段返回非负整数时长', () => {
  const input = VideoToolSchemas.propose_narration.input;
  const { output } = BatchNarration;
  const defaults = { mode: 'synthesize' };
  const request = {
    mode: 'synthesize',
    summary: '批量配音',
    clipIds: ['intro'],
    profileId: 'local-demo',
    voice: '  demo  ',
    speed: 1.5,
    retimeStrategy: 'compress_gaps',
    syncVisualTrack: false,
  };
  expect(input.parse(defaults)).toEqual(defaults);
  expect(input.parse(request)).toEqual({ ...request, voice: 'demo' });
  for (const invalid of [
    { clipIds: [] },
    { clipIds: [' '] },
    { profileId: ' ' },
    { voice: ' ' },
    { speed: 0.49 },
    { speed: 2.01 },
    { retimeStrategy: 'trim' },
    { syncVisualTrack: 'yes' },
  ])
    expect(input.safeParse({ ...request, ...invalid }).success).toBe(false);
  const result = {
    card,
    synthesizedClipIds: ['intro'],
    durationByClip: { intro: 6000 },
    visualSynced: false,
  };
  expect(output.parse(result)).toMatchObject(result);
  const partialResult = {
    ...result,
    clampedMainClips: [
      {
        clipId: 'main-1',
        requestedTicks: 268_800,
        appliedTicks: 104_400,
        unappliedSeconds: 2.74,
        reason: '保护原语动画最晚动作时刻（6.69s）',
      },
    ],
    beatsNeedRealign: ['overlay-act1'],
    failedClips: [{ clipId: 'scene-2', reason: '单句配音超时（超过 120 秒无响应）' }],
    remainingClipIds: ['scene-3'],
    message: '已完成 1 句，失败 1 句：scene-2（单句配音超时（超过 120 秒无响应））',
  };
  expect(output.parse(partialResult)).toMatchObject(partialResult);
  const namedResult = {
    ...result,
    clampedMainClips: [
      {
        clipId: 'main-2',
        title: '第二幕 · 主画',
        requestedTicks: 240_000,
        appliedTicks: 120_000,
        unappliedSeconds: 2,
        reason: '保护原语动画最晚动作时刻（4s）',
      },
    ],
    beatsNeedRealign: ['overlay-act1'],
    beatsNeedRealignDetails: [
      {
        clipId: 'overlay-act1',
        title: '第一幕 · 逐词解码与显存带宽',
        trackId: 'overlay',
        templateId: 'principle_timeline_bars',
        startSeconds: 0,
        endSeconds: 9.82,
      },
    ],
    occlusionRelaxedMainClipIds: ['main-1'],
    message: '点名摘要',
  };
  expect(output.parse(namedResult)).toMatchObject(namedResult);
  expect(
    output.safeParse({
      ...result,
      beatsNeedRealignDetails: [
        {
          clipId: 'overlay-act1',
          title: '非法时间',
          trackId: 'overlay',
          startSeconds: -1,
          endSeconds: 2,
        },
      ],
    }).success,
  ).toBe(false);
  expect(
    output.safeParse({
      ...result,
      clampedMainClips: [
        {
          clipId: 'main-1',
          requestedTicks: 0,
          appliedTicks: 0,
          unappliedSeconds: 0,
          reason: '无效',
        },
      ],
    }).success,
  ).toBe(false);
  for (const durationByClip of [{ intro: -1 }, { intro: 0.5 }, { ' ': 6000 }])
    expect(output.safeParse({ ...result, durationByClip }).success).toBe(false);
});

it('音频包装至少有一项有效内容，校验预设、增益、音效数量与起点', () => {
  const { input, output } = AutoEditBranches.audio_package;
  const summary = '音频包装';
  const bgm = { presetId: 'cosmic_pad', trackId: 'music', gainDb: -48 };
  const sfx = { sfxId: 'pop', startTick: 0, trackId: 'audio', gainDb: 12 };
  expect(input.parse({ summary, bgm })).toEqual({ summary, bgm: { ...bgm, loopToEnd: true } });
  expect(input.parse({ summary, sfx: [sfx] })).toEqual({ summary, sfx: [sfx] });
  expect(input.parse({ summary, audioMix })).toEqual({ summary, audioMix });
  expect(output.parse({ card })).toMatchObject({ card });

  const requirement = '音频包装至少需要指定底乐、微音效或混音配置之一';
  expect(() => input.parse({ summary })).toThrow(requirement);
  expect(() => input.parse({ summary, sfx: [] })).toThrow(requirement);
  for (const invalid of [
    {},
    { summary, bgm: { ...bgm, presetId: 'unknown' } },
    { summary, bgm: { ...bgm, gainDb: -48.01 } },
    { summary, sfx: [{ ...sfx, sfxId: 'unknown' }] },
    { summary, sfx: [{ ...sfx, gainDb: 12.01 }] },
    { summary, sfx: [{ ...sfx, startTick: -1 }] },
    { summary, sfx: Array.from({ length: 65 }, () => sfx) },
  ])
    expect(input.safeParse(invalid).success).toBe(false);
});

it('舞台模板提案校验模板标识、片段起点及暂存路径', () => {
  const { input, output } = SceneBranches.template;
  const request = {
    summary: '插入舞台',
    templateId: 'three_hero_stage',
    startTick: 0,
    trackId: 'main',
    clipTitle: '  开场舞台  ',
  };
  expect(input.parse(request)).toEqual({ ...request, clipTitle: '开场舞台' });
  for (const invalid of [{ templateId: 'unknown' }, { startTick: -1 }, { clipTitle: ' ' }])
    expect(input.safeParse({ ...request, ...invalid }).success).toBe(false);
  const result = { card, stagingPath: 'scenes/.staging/intro.ts' };
  expect(output.parse(result)).toMatchObject(result);
  expect(output.safeParse({ ...result, stagingPath: 'scenes/intro.ts' }).success).toBe(false);
});

it('竖屏重排校验片段列表和填充方式，返回布局提醒数', () => {
  const { input, output } = AutoEditBranches.portrait_reflow;
  const request = { summary: '重排', clipIds: ['intro'], defaultFit: 'blur_background' };
  expect(input.parse({})).toEqual({});
  expect(input.parse(request)).toEqual(request);
  expect(input.safeParse({ clipIds: [] }).success).toBe(false);
  expect(input.safeParse({ defaultFit: 'stretch' }).success).toBe(false);
  expect(output.parse({ card, warningCount: 0 })).toMatchObject({ card, warningCount: 0 });
  expect(output.safeParse({ card, warningCount: -1 }).success).toBe(false);
});

it('静音排时复用阅读语速范围，返回更新的片段数', () => {
  const { input, output } = AutoEditBranches.silent_pacing;
  const request = { summary: '静音排时', cpm: 220 };
  expect(input.parse({})).toEqual({});
  expect(input.parse(request)).toEqual(request);
  expect(input.safeParse({ cpm: 59 }).success).toBe(false);
  expect(input.safeParse({ cpm: 601 }).success).toBe(false);
  expect(output.parse({ card, updatedClipCount: 1 })).toMatchObject({ card, updatedClipCount: 1 });
  expect(output.safeParse({ card, updatedClipCount: 0.5 }).success).toBe(false);
});

it('录屏粗剪必须指定片段，返回裁掉的等待区间数', () => {
  const { input, output } = AutoEditBranches.trim_capture_idles;
  expect(input.parse({ clipId: 'capture' })).toEqual({ clipId: 'capture' });
  expect(input.safeParse({}).success).toBe(false);
  expect(input.safeParse({ clipId: ' ' }).success).toBe(false);
  expect(output.parse({ card, trimmedSpanCount: 2 })).toMatchObject({ card, trimmedSpanCount: 2 });
  expect(output.safeParse({ card, trimmedSpanCount: -1 }).success).toBe(false);
  expect(
    output.safeParse({ card: { ...card, status: 'rejected' }, trimmedSpanCount: 0 }).success,
  ).toBe(false);
});

it.each([
  { type: 'set_track_audio', trackId: 'voiceover', gainDb: -5, muted: false },
  { type: 'set_audio_mix', audioMix },
  { type: 'set_pronunciation_dict', rules: [rule] },
  {
    type: 'edit_take',
    clipId: clip.id,
    takeId: clip.activeTakeId,
    text: '纠正旁白',
    secondaryText: '',
  },
  { type: 'remove_track', trackId: 'voiceover' },
  {
    type: 'set_media_playback',
    clipId: 'intro',
    takeId: 'a',
    playback: { mode: 'play', speed: 1, reverse: false, loop: true },
  },
])('智能体和创作者共享编辑命令 $type', (command) => {
  expect(ProposedCommandSchema.parse(command)).toEqual(command);
  expect(WorkCommandSchema.parse(command)).toEqual(command);
  expect(
    VideoToolSchemas.propose_timeline_edit.input.parse({ summary: '音频调整', commands: [command] })
      .commands,
  ).toEqual([command]);
});

it.each([
  {
    type: 'edit_take',
    clipId: clip.id,
    takeId: clip.activeTakeId,
    text: '纠正旁白',
    clearAudio: true,
  },
  { type: 'lock_clip', clipId: clip.id },
  { type: 'unlock_clip', clipId: clip.id },
  { type: 'register_asset', asset },
  { type: 'update_asset', asset },
  {
    type: 'set_provenance',
    clipId: clip.id,
    provenance: {
      id: 'source',
      source: { kind: 'asset', assetId: asset.id },
      licenseStatus: 'owned',
    },
  },
])('创作者独享命令 $type 不能出现在提案中', (command) => {
  expect(WorkCommandSchema.parse(command)).toEqual(command);
  expect(ProposedCommandSchema.safeParse(command).success).toBe(false);
});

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
  expect(Object.keys(VideoToolSchemas)).toHaveLength(15);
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
