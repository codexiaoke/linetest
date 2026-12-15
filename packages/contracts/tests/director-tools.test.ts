import { expect, it } from 'vitest';
import {
  SceneSource,
  SceneBranches,
  PreviewBranches,
  ExportBranches,
  AutoEditBranches,
  AssetInventory,
  BatchNarration,
  ProposedCommandSchema,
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
    speechEngine: { provider: 'mcp_speech', label: '本地试听', configured: true },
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
    driver: 'mcp_speech',
    enabled: true,
    configured: true,
    hasSecret: false,
    supportsTimestamps: true,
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
  for (const invalid of [{ templateId: '../unknown' }, { startTick: -1 }, { clipTitle: ' ' }])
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
