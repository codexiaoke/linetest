import { expect, it } from 'vitest';
import {
  FILM_FONTS,
  ProposedCommandSchema,
  VideoToolSchemas,
  WorkCommandSchema,
} from '../src/index.js';
import { asset, card, clip, work } from './fixtures.js';

const workOutput = VideoToolSchemas.inspect_work.output.shape;
const inventory = workOutput.outline.unwrap().shape.inventory.unwrap();

it('导入兼容单项和两种 1–8 项批次，禁止空批次、超限、嵌套或缺少来源字段', () => {
  const { input, output } = VideoToolSchemas.inspect_media;
  const source = { source: 'plugin', pluginId: 'wikimedia_commons_media', itemId: 'page:42' };
  const item = { assetId: 'a', kind: 'image', deduplicated: false };
  expect(input.parse({ importFrom: source }).importFrom).toEqual(source);
  expect(output.parse(item)).toEqual(item);
  for (const count of [0, 1, 8, 9]) {
    const items = Array.from({ length: count }, () => source);
    const valid = count === 1 || count === 8;
    for (const importFrom of [items, { source: 'batch', items }]) {
      expect(input.safeParse({ importFrom }).success).toBe(valid);
    }
    expect(output.safeParse({ items: items.map(() => item) }).success).toBe(valid);
  }
  for (const bad of [[source], { source: 'batch', items: [source] }, { source: 'generate' }]) {
    expect(input.safeParse({ importFrom: [source, bad] }).success).toBe(false);
  }
});

it('导演会话注册 8 个剪辑工具与 4 个子智能体编排工具', () => {
  expect(Object.keys(VideoToolSchemas)).toEqual([
    'inspect_work',
    'inspect_media',
    'write_scene',
    'edit_timeline',
    'speak_narration',
    'preview_canvas',
    'ask_user',
    'export_work',
    'orchestrator_capabilities',
    'delegate_task',
    'task_status',
    'task_cancel',
  ]);
  const { input } = VideoToolSchemas.delegate_task;
  expect(input.parse({ task: '评价一下当前作品' })).toEqual({ task: '评价一下当前作品' });
  for (const bad of [
    { task: '   ' },
    { task: 'x', timeoutMs: 500 },
    { task: 'x', role: 'admin' },
  ]) {
    expect(input.safeParse(bad).success).toBe(false);
  }
});

const audioMix = { duckingEnabled: false, duckingGainDb: -8 };
const rule = { id: 'cache', term: 'Cache', reading: '缓存' };

it('作品大纲保留轨道与片段摘要，并按作品契约交付画幅、帧率、时长和配置', () => {
  const output = workOutput.outline.unwrap();
  const { aspectRatio, fps, visualTheme } = work;
  const outline = {
    workId: work.metadata.id,
    title: work.metadata.title,
    titleSource: 'user',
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
    totalDurationSec: 0.11,
    visualTheme,
    fonts: FILM_FONTS,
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
    { titleSource: undefined },
    { titleSource: 'unknown' },
    { aspectRatio: '1:1' },
    { fps: { numerator: 24, denominator: 0 } },
    { totalDurationSec: -1 },
    { totalDurationTicks: -1 },
    { totalDurationTicks: 0.5 },
    { fonts: [{ id: 'missing-metadata' }] },
    { visualTheme: { ...visualTheme, accent: 'blue' } },
    { audioMix: { duckingEnabled: true, duckingGainDb: -25 } },
    { pronunciationDict: [{ ...rule, reading: ' ' }] },
    { pendingCardCount: -1 },
    { pendingCardCount: 0.5 },
  ])
    expect(output.safeParse({ ...outline, ...invalid }).success).toBe(false);
});

it('导演清单只接受归档相对路径或标明外部的文件名，拒绝本地文件 URL', () => {
  const record = inventory.shape.assets.element;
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
  const output = inventory;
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

it('作品检查可同时取大纲、技能和模板，保留素材理解摘要', () => {
  const { input } = VideoToolSchemas.inspect_work;
  expect(input.parse({})).toMatchObject({ includeAssets: true, templateLimit: 5 });
  const request = {
    includeOutline: true,
    includeAssets: false,
    skills: [{ name: 'packaging', file: 'templates.md' }],
    templateQuery: '字幕',
    templateKind: 'component',
    templateLimit: 12,
  };
  expect(input.parse({ ...request, debug: true })).toEqual(request);
  for (const bad of [
    { clipIds: [] },
    { clipIds: Array(33).fill('a') },
    { skills: Array(13).fill({ name: 'a' }) },
    { skill: { name: 'a', file: '../secret.md' } },
    { templateLimit: 13 },
  ])
    expect(input.safeParse(bad).success).toBe(false);
  const record = {
    ...asset,
    durationSec: 1.23,
    imageSize: { widthPx: 480, heightPx: 320 },
    visualNote: { summary: '画面' },
  };
  expect(inventory.shape.assets.element.parse(record)).toMatchObject(record);
});

it('自定义画面源码工具仅接受作品内正式和暂存的 TypeScript 画面路径', () => {
  const { input } = VideoToolSchemas.inspect_work;
  const output = workOutput.sceneSource.unwrap();
  const source = 'export const props = {};';
  for (const path of ['scenes/章节/镜头.ts', 'scenes/.staging/镜头.take-b.tsx']) {
    expect(input.parse({ path })).toMatchObject({ path });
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
  const { input, output } = VideoToolSchemas.write_scene;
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

it('批量配音按片段返回非负秒数并保留部分失败和主画钳位提示', () => {
  const { input, output } = VideoToolSchemas.speak_narration;
  const defaults = {};
  const request = {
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
    clipIds: ['intro'],
    durationSecByClip: { intro: 0.1 },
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
    failedClips: [{ clipId: 'scene-2', reason: '单句配音超时（超过 120 秒无响应）' }],
    message: '已完成 1 句，失败 1 句：scene-2（单句配音超时（超过 120 秒无响应））',
  };
  expect(output.parse(partialResult)).toMatchObject(partialResult);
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
  for (const durationSecByClip of [{ intro: -1 }, { intro: Infinity }, { ' ': 6000 }])
    expect(output.safeParse({ ...result, durationSecByClip }).success).toBe(false);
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
    VideoToolSchemas.edit_timeline.input.parse({ summary: '音频调整', commands: [command] })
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
  expect(VideoToolSchemas.edit_timeline.input.safeParse({ commands: [command] }).success).toBe(
    false,
  );
});

it('局部审片只接受画面内的有效矩形，桥接二次解析保留裁切且不混用其他预览模式', () => {
  const { input } = VideoToolSchemas.preview_canvas;
  const region = [0.25, 0.5, 0.75, 0.5];
  for (const source of [{ atSec: [1] }, { rangeSec: [1, 2] }, { clipId: 'clip' }]) {
    const request = { ...source, region, cardId: 'pending' };
    expect(input.parse(input.parse(request))).toMatchObject(request);
  }
  for (const bad of [
    { region: [0, 0, 1] },
    { region: [-0.1, 0, 1, 1] },
    { region: [0, 0, 0, 1] },
    { region: [0, 0.8, 1, 0.3] },
    { region: [0.2, 0, 0.9, 1] },
    { video: true },
    { motionCheck: true },
  ])
    expect(input.safeParse({ region, rangeSec: [0, 1], ...bad }).success).toBe(false);
  expect(input.safeParse({ region, atSec: [0], compareWith: { assetId: 'shot' } }).success).toBe(
    false,
  );
});

it('画布按秒抽帧可切换画幅和待审方案，视频区间最长三十秒', () => {
  const { input, output } = VideoToolSchemas.preview_canvas;
  expect(
    input.parse({ atSec: [0, 1.25], aspectRatio: '9:16', cardId: 'card', extra: true }),
  ).toEqual({
    atSec: [0, 1.25],
    aspectRatio: '9:16',
    cardId: 'card',
    sampleCount: 9,
    video: false,
    maxEdge: 640,
    fps: 15,
    includeAudio: true,
    saveOnly: false,
  });
  expect(input.parse({ clipId: 'a', planId: 'p', strategy: 'review' })).toMatchObject({
    planId: 'p',
  });
  expect(input.parse({ video: true, rangeSec: [1, 31] })).toMatchObject({ rangeSec: [1, 31] });
  // 桥接和宿主都要看到请求总量，限制与提示由实际取样入口处理。
  for (const request of [{ atSec: Array(17).fill(0) }, { sampleCount: 20 }])
    expect(input.parse(input.parse(request))).toMatchObject(request);
  for (const bad of [
    { atSec: [] },
    { atSec: [-1] },
    { sampleCount: 1 },
    { rangeSec: [2, 2] },
    { rangeSec: [3, 1] },
    { rangeSec: [0, 30.01], video: true },
    { planId: 'p', cardId: 'c' },
    { sampleCount: 2.5 },
    { maxEdge: 961 },
    { fps: 9 },
  ])
    expect(input.safeParse(bad).success).toBe(false);
  const video = {
    previewPath: '.linetest/agent-preview/clip.mp4',
    mimeType: 'video/mp4',
    aspectRatio: '16:9',
    startSec: 0,
    endSec: 2,
    durationSec: 2,
    widthPx: 640,
    heightPx: 360,
    fps: 15,
    hasAudio: true,
    sizeBytes: 1024,
  };
  expect(output.parse(video)).toEqual(video);
  expect(output.safeParse({ ...video, previewPath: '/tmp/clip.mp4' }).success).toBe(false);
});

it('导出默认为视频，预检与字幕各自校验，封面选点与文案章节只收自然秒', () => {
  const { input, output } = VideoToolSchemas.export_work;
  expect(input.parse({})).toEqual({ kind: 'video' });
  expect(input.parse({ compact: true, resolution: '4k' })).toEqual({
    kind: 'video',
    resolution: '4k',
    compact: true,
  });
  expect(input.safeParse({ compact: true, layer: 'overlay' }).success).toBe(false);
  expect(input.safeParse({ compact: true, kind: 'cover' }).success).toBe(false);
  expect(input.parse({ kind: 'preflight', aspectRatios: ['9:16'] })).toEqual({
    kind: 'preflight',
    aspectRatios: ['9:16'],
  });
  expect(input.parse({ kind: 'subtitles', bilingual: true, format: 'vtt' })).toEqual({
    kind: 'subtitles',
    bilingual: true,
    format: 'vtt',
  });
  expect(input.parse({ kind: 'cover' })).toEqual({ kind: 'cover' });
  const cover = { kind: 'cover', atSec: 0, title: '🎬'.repeat(16), subtitle: '字'.repeat(24) };
  expect(input.parse(cover)).toEqual(cover);
  const publish = {
    kind: 'publish_text',
    title: '长'.repeat(17),
    description: '正文',
    tags: ['话题'],
    chapters: [
      { atSec: 0, title: '开场' },
      { atSec: 1.25, title: '第二章' },
    ],
  };
  expect(input.parse(publish)).toEqual(publish);
  for (const bad of [
    { kind: 'status' },
    { kind: 'status', jobId: 'c68f6dcc-c00b-4c58-a0ed-8896f2298b47', waitSec: 31 },
    { waitSec: 5 },
    { fps: 50 },
    { resolution: '480p' },
    { format: 'ass' },
    { kind: 'cover', atSec: 0 },
    { ...cover, atSec: -1 },
    { ...cover, title: '长'.repeat(17) },
    { ...cover, subtitle: '长'.repeat(25) },
    { ...cover, aspectRatios: ['9:16', '9:16'] },
    { ...publish, tags: undefined },
    { ...publish, chapters: [] },
    { ...publish, chapters: [{ atTick: 0, title: '开场' }] },
    { ...publish, chapters: [{ atSec: 0, title: '开\n场' }] },
  ])
    expect(input.safeParse(bad).success).toBe(false);
  const preflight = { ok: true, issues: [] };
  for (const result of [
    preflight,
    {
      outputPath: 'exports/clip.mp4',
      preflight,
      jobId: 'c68f6dcc-c00b-4c58-a0ed-8896f2298b47',
      status: 'completed',
      durationSec: 12,
    },
    { outputPath: 'exports/clip.vtt', format: 'vtt', cueCount: 1 },
    { candidates: [{ atSec: 0.75, reason: '画幅完整' }] },
    { outputPaths: ['exports/cover.png'] },
    { outputPath: 'exports/publish.md' },
  ])
    expect(output.parse(result)).toEqual(result);
  expect(output.safeParse({ candidates: [{ atTick: 0, reason: '过时' }] }).success).toBe(false);
});
