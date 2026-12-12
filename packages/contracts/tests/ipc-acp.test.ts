import { expect, expectTypeOf, it } from 'vitest';
import {
  SceneBranches,
  ProvenanceQuery,
  PreviewBranches,
  NarrationText,
  ClipDetails,
  AppConfigSchema,
  CaptureEventsSchema,
  CaptureWindowSchema,
  CaptureStateSchema,
  narrationDuckWindows,
  CanvasSelectionContextSchema,
  ChatMessageSchema,
  DesktopRequestSchema,
  ExportPresetSchema,
  JobRecordSchema,
  LayoutIssueSchema,
  PluginStatusSummarySchema,
  VideoProxyIndexSchema,
  VideoProxyStateSchema,
  ProxyDecodeFailureReportSchema,
  VideoToolSchemas,
  WorkbenchSnapshotSchema,
  type WorkbenchSnapshot,
} from '../src/index.js';
import { card, clip, emptySnapshot, move, narration, work } from './fixtures.js';

it('采集窄桥默认值兼容已有快照，窗口、坐标和等待区间拒绝非法输入', () => {
  expect(WorkbenchSnapshotSchema.parse(emptySnapshot).capture).toEqual({ status: 'idle' });
  const start = { type: 'start_capture', windowId: 2, windowTitle: 'A', insertAtTick: 0 };
  expect(DesktopRequestSchema.parse(start)).toEqual({
    ...start,
    countdownSeconds: 3,
    autoCursor: true,
    autoZoom: false,
  });
  for (const request of [
    { type: 'stop_capture' },
    { type: 'retake_capture' },
    { type: 'cancel_capture' },
    { type: 'trim_capture_idles', clipId: 'a' },
  ])
    expect(DesktopRequestSchema.parse(request)).toEqual(request);
  for (const request of [
    { ...start, countdownSeconds: 6 },
    { ...start, countdownSeconds: -1 },
    { ...start, pid: 0 },
    { type: 'start_capture', windowId: 0, windowTitle: 'A' },
    { type: 'stop_capture', path: '/tmp/private' },
    { type: 'trim_capture_idles', clipId: ' ' },
  ])
    expect(DesktopRequestSchema.safeParse(request).success).toBe(false);
  expect(CaptureEventsSchema.parse({ clicks: [] })).toEqual({
    schemaVersion: 1,
    clicks: [],
    idleSpans: [],
  });
  for (const doc of [
    { schemaVersion: 2, clicks: [] },
    { clicks: [{ tick: 0, x: 2, y: 1 }] },
    { clicks: [], idleSpans: [{ startTick: 1, endTick: 1 }] },
  ])
    expect(CaptureEventsSchema.safeParse(doc).success).toBe(false);
  expect(CaptureStateSchema.safeParse({ status: 'recording', windowId: 1 }).success).toBe(false);
  expect(
    CaptureWindowSchema.safeParse({ windowId: 1, title: '', appName: 'App', width: 0, height: 1 })
      .success,
  ).toBe(false);
});

it('空配置填充暗黑主题及本机默认设置，接受跟随系统', () => {
  expect(AppConfigSchema.parse({})).toMatchObject({
    uiTheme: 'dark',
    recentWorks: [],
    recentCourses: [],
    plugins: {},
    preferredAgent: null,
  });
  expect(
    AppConfigSchema.parse({
      uiTheme: 'system',
      plugins: { tts: { enabled: true, settings: { voice: 'sample' } } },
    }).uiTheme,
  ).toBe('system');
  expect(AppConfigSchema.safeParse({ uiTheme: 'night' }).success).toBe(false);
});
it('导出可配置响度与画布直通，旧预设保留原字段', () => {
  const preset = AppConfigSchema.parse({}).defaultExportPreset;
  expect(ExportPresetSchema.parse(preset)).toEqual(preset);
  expect(preset).not.toHaveProperty('normalizeLoudness');
  const configured = {
    ...preset,
    normalizeLoudness: true,
    targetLufs: -16,
    preferFastCanvasEncode: false,
  };
  const config = {
    defaultExportPreset: configured,
    ffmpegPath: '/tmp/synthetic-ffmpeg',
    recentCourses: [{ path: '/tmp/synthetic-course', title: '缓存原理' }],
  };
  expect(AppConfigSchema.parse(config)).toMatchObject(config);
  for (const targetLufs of [-31, -5]) {
    expect(ExportPresetSchema.safeParse({ ...configured, targetLufs }).success).toBe(false);
  }
  expect(AppConfigSchema.safeParse({ ffmpegPath: '' }).success).toBe(false);
});

it.each(['media_source', 'generative_media', 'speech', 'scene_pack'])(
  '插件摘要支持 %s 槽位且拒绝凭据字段',
  (kind) => {
    const plugin = {
      id: 'plugin',
      name: '示例',
      kind,
      description: '',
      enabled: true,
      configured: false,
    };
    expect(PluginStatusSummarySchema.parse(plugin)).toEqual({
      ...plugin,
      publicSettings: {},
      hasSecret: false,
      tools: [],
    });
    expect(PluginStatusSummarySchema.safeParse({ ...plugin, apiKey: 'synthetic' }).success).toBe(
      false,
    );
  },
);
it('画布多模态选区必须引用片段并限制在可见画幅内', () => {
  const selection = {
    frameIndex: 10,
    aspectRatio: '9:16',
    clipId: 'intro',
    elementId: 'f',
    region: { x: 0.1, y: 0.2, width: 0.4, height: 0.6 },
    image: { mimeType: 'image/png', data: 'iVBORw0KGgo=' },
  };
  expect(CanvasSelectionContextSchema.parse(selection)).toEqual(selection);
  expect(
    CanvasSelectionContextSchema.safeParse({ ...selection, region: { ...selection.region, x: 1 } })
      .success,
  ).toBe(false);
  expect(CanvasSelectionContextSchema.safeParse({ ...selection, clipId: undefined }).success).toBe(
    false,
  );
});
it('快照兼容缺省通道，切换请求接受预设、自定义启动命令或自动探测', () => {
  expect(WorkbenchSnapshotSchema.parse(emptySnapshot).preferredAgent).toBeNull();
  const preferredAgent = { id: 'custom', command: '/local/test agent.js', args: ['a b', '--rpc'] };
  for (const preferred of [null, preferredAgent]) {
    const request = { type: 'set_preferred_agent', preferredAgent: preferred };
    expect(DesktopRequestSchema.parse(request)).toEqual(request);
    expect(
      WorkbenchSnapshotSchema.parse({ ...emptySnapshot, preferredAgent: preferred }).preferredAgent,
    ).toEqual(preferred);
  }
  expect(
    DesktopRequestSchema.parse({
      type: 'set_preferred_agent',
      preferredAgent: { id: 'pi', command: 'pi-acp' },
    }),
  ).toMatchObject({ preferredAgent: { args: [] } });
  for (const bad of [
    undefined,
    { id: 'pi', command: ' ' },
    { ...preferredAgent, args: 'test' },
    { ...preferredAgent, plugins: {} },
  ])
    expect(
      DesktopRequestSchema.safeParse({ type: 'set_preferred_agent', preferredAgent: bad }).success,
    ).toBe(false);
  expect(WorkbenchSnapshotSchema.safeParse({ ...emptySnapshot, plugins: {} }).success).toBe(false);
});
it('同一对话容纳文本、思考与四种内联交互', () => {
  const options = [{ id: 'once', label: '仅本次' }];
  const permission = {
    kind: 'permission',
    requestId: 'p',
    description: '访问样例',
    options,
    response: { status: 'answered', optionId: 'once' },
  };
  const message = {
    id: 'reply',
    role: 'agent',
    items: [
      { kind: 'text', text: '选择镜头' },
      { kind: 'thought', text: '核对时序' },
      { kind: 'modification', card },
      permission,
      {
        kind: 'clarification',
        requestId: 'q',
        prompt: '选版',
        fields: [{ kind: 'multiple_choice', id: 'takes', label: '版本', required: true, options }],
        status: 'pending',
      },
      { kind: 'session_config', id: 'mode', label: '执行模式', options, value: 'once' },
    ],
  };
  expect(ChatMessageSchema.parse(message).items).toHaveLength(6);
  for (const item of [permission, { ...permission, toolKind: 'execute', toolCallId: 'run' }]) {
    expect(ChatMessageSchema.parse({ ...message, items: [item] }).items).toEqual([item]);
  }
  expect(
    ChatMessageSchema.safeParse({
      ...message,
      items: [{ ...permission, response: { status: 'answered', optionId: 'missing' } }],
    }).success,
  ).toBe(false);
});
it('工具桥校验四个只读工具的输入与结果', () => {
  const outline = VideoToolSchemas.get_work_outline;
  expect(outline.input.parse({})).toEqual({});
  const { aspectRatio, fps, visualTheme } = work;
  expect(
    outline.output.parse({
      workId: 'lesson',
      title: '课程',
      tracks: [],
      aspectRatio,
      fps,
      visualTheme,
      totalDurationTicks: 0,
    }).tracks,
  ).toEqual([]);
  expect(ClipDetails.input.parse({ clipId: 'intro' }).clipId).toBe('intro');
  expect(
    ClipDetails.output.parse({ clip, clicks: [{ tick: 100, x: 0, y: 1 }] }).clicks,
  ).toHaveLength(1);
  expect(ProvenanceQuery.input.parse({ source: 'src.ts' }).source).toBe('src.ts');
  expect(ProvenanceQuery.output.parse({ matches: [] }).matches).toEqual([]);
  const frames = PreviewBranches.frames;
  expect(frames.input.safeParse({ aspectRatio: '16:9', frameIndices: [0, 5] }).success).toBe(true);
  expect(frames.input.safeParse({ aspectRatio: '16:9', frameIndices: [-1] }).success).toBe(false);
  expect(
    frames.output.safeParse({
      frames: [
        { frameIndex: 0, image: { mimeType: 'image/png', data: 'iVBORw0KGgo=' }, issues: [] },
      ],
    }).success,
  ).toBe(true);
  expect(frames.output.safeParse({ frames: [{ frameIndex: 0, issues: [] }] }).success).toBe(false);
});
it('仅预览输出允许逐帧报告素材解码失败，不扩展排版问题或工具输入', () => {
  const issue = {
    kind: 'media_decode_failed',
    elementIds: ['shot'],
    message: '素材「海边」这一帧没能解码，画面是占位',
  };
  const frame = { frameIndex: 5, issues: [issue] };
  const image = { mimeType: 'image/png', data: 'iVBORw0KGgo=' };
  const preview = VideoToolSchemas.preview;
  expect(preview.output.parse({ frames: [{ ...frame, image }] })).toEqual({
    frames: [{ ...frame, image }],
  });
  for (const mode of ['storyboard', 'clip', 'range']) {
    const result = { mode, aspectRatio: '16:9', frames: [{ ...frame, timeSec: 0.2 }] };
    expect(preview.output.parse(result)).toEqual(result);
  }
  expect(LayoutIssueSchema.safeParse(issue).success).toBe(false);
  expect(
    preview.input.safeParse({
      mode: 'frames',
      aspectRatio: '16:9',
      frameIndices: [5],
      issues: [issue],
    }).success,
  ).toBe(false);
});
it('四种提案输入按领域区分，输出允许待审、受锁阻挡或按权限自动接受的卡，禁止已拒绝态', () => {
  const take = { summary: '再试一版', clipId: 'intro', takeId: 'b', label: '新候选' };
  const proposals = [
    [VideoToolSchemas.propose_timeline_edit, { summary: '移动', commands: [move] }],
    [
      SceneBranches.primitive,
      { ...take, scene: { kind: 'primitive_scene', objects: [], actions: [] } },
    ],
    [
      VideoToolSchemas.propose_timeline_edit,
      {
        summary: '降低音量',
        commands: [
          {
            type: 'add_effect',
            clipId: 'intro',
            effect: { id: 'vol', kind: 'gain', gainDb: -4, range: { startTick: 0, endTick: 600 } },
          },
        ],
      },
    ],
    [NarrationText, { ...take, narration }],
  ] as const;
  for (const [tool, input] of proposals) {
    expect(tool.input.safeParse(input).success).toBe(true);
    expect(tool.output.safeParse({ card }).success).toBe(true);
    expect(tool.output.safeParse({ card: { ...card, status: 'accepted' } }).success).toBe(true);
    expect(tool.output.safeParse({ card: { ...card, status: 'rejected' } }).success).toBe(false);
  }
});
it('快照区分空态、正式作品与修改卡投影，嵌套数组在类型和运行时均只读', () => {
  expect(WorkbenchSnapshotSchema.parse(emptySnapshot).uiTheme).toBe('dark');
  const timeline = {
    clips: [
      { clipId: 'intro', trackId: 'voiceover', range: clip.range, startFrame: 1, endFrame: 3 },
    ],
    unresolved: [],
  };
  const base = { status: 'base', work, timeline };
  const snapshot = WorkbenchSnapshotSchema.parse({ ...emptySnapshot, view: base });
  expectTypeOf(snapshot).toEqualTypeOf<WorkbenchSnapshot>();
  if (snapshot.view.status !== 'base') throw new Error('缺少作品');
  expectTypeOf(snapshot.view.work.assets).toMatchTypeOf<readonly unknown[]>();
  expect(Object.isFrozen(snapshot.view.work.tracks)).toBe(true);
  expect(Object.isFrozen(snapshot.view.work.tracks[0]?.clips[0])).toBe(true);
  expect(Object.isFrozen(work.tracks)).toBe(false);
  expect(
    WorkbenchSnapshotSchema.safeParse({
      ...emptySnapshot,
      view: { ...base, status: 'preview', cardId: 'p' },
    }).success,
  ).toBe(true);
  expect(
    WorkbenchSnapshotSchema.safeParse({ ...emptySnapshot, view: { ...base, status: 'preview' } })
      .success,
  ).toBe(false);
  expect(WorkbenchSnapshotSchema.safeParse({ ...emptySnapshot, uiTheme: 'system' }).success).toBe(
    false,
  );
  expect(WorkbenchSnapshotSchema.safeParse({ ...emptySnapshot, undoCount: -1 }).success).toBe(
    false,
  );
});
it('后台进度与 IPC 请求拒绝非法状态', () => {
  const job = { id: 'export', kind: 'export', title: '导出竖版', snapshotId: 'version' };
  expect(
    JobRecordSchema.safeParse({ ...job, state: { status: 'running', progress: 1.5 } }).success,
  ).toBe(false);
  expect(
    JobRecordSchema.parse({ ...job, state: { status: 'failed', message: '编码器退出' } }).state
      .status,
  ).toBe('failed');
  expect(DesktopRequestSchema.safeParse({ type: 'command', command: move }).success).toBe(true);
  expect(
    DesktopRequestSchema.safeParse({
      type: 'create_work',
      directory: '/tmp/synthetic-work',
      title: '缓存原理',
      aspectRatio: '16:9',
    }).success,
  ).toBe(true);
  expect(DesktopRequestSchema.safeParse({ type: 'open_work' }).success).toBe(true);
  expect(DesktopRequestSchema.safeParse({ type: 'create_snapshot', label: '初剪版' }).success).toBe(
    true,
  );
  expect(DesktopRequestSchema.safeParse({ type: 'start_export' }).success).toBe(true);
  expect(DesktopRequestSchema.safeParse({ type: 'cancel_job', jobId: 'export' }).success).toBe(
    true,
  );
  expect(DesktopRequestSchema.safeParse({ type: 'send_raw_ipc', channel: 'fs' }).success).toBe(
    false,
  );
});

it('修改一个配置的默认导出帧率不影响其他配置', () => {
  const first = AppConfigSchema.parse({});
  first.defaultExportPreset.fps.numerator = 60;
  expect(AppConfigSchema.parse({}).defaultExportPreset.fps.numerator).toBe(30);
});

it('素材、配音和字幕请求封闭校验，字幕缺省为 SRT', () => {
  for (const request of [
    { type: 'import_asset' },
    { type: 'import_asset', filePath: '/tmp/画面.png', insertAtTick: 0, trackId: 'overlay' },
    { type: 'generate_tts', clipId: 'v', voice: 'Tingting' },
    { type: 'export_subtitles', format: 'vtt', outputPath: '字幕.vtt', bilingual: true },
  ])
    expect(DesktopRequestSchema.parse(request)).toEqual(request);
  expect(DesktopRequestSchema.parse({ type: 'export_subtitles' })).toEqual({
    type: 'export_subtitles',
    format: 'srt',
  });
  for (const request of [
    { type: 'import_asset', insertAtTick: -1 },
    { type: 'import_asset', path: '?' },
    { type: 'generate_tts', clipId: ' ' },
    { type: 'export_subtitles', format: 'txt' },
    { type: 'export_subtitles', bilingual: 'yes' },
  ])
    expect(DesktopRequestSchema.safeParse(request).success).toBe(false);
});

it('旧工作台快照兼容课程和竖屏提示的默认值，新快照冻结告警', () => {
  expect(WorkbenchSnapshotSchema.parse(emptySnapshot)).toMatchObject({
    course: null,
    recentCourses: [],
    portraitWarnings: [],
  });
  const warning = {
    clipId: 'intro',
    elementId: 'code',
    reason: 'small_text',
    message: '代码字号偏小',
  };
  const snapshot = WorkbenchSnapshotSchema.parse({
    ...emptySnapshot,
    portraitWarnings: [
      warning,
      { clipId: 'intro', elementId: 'card', reason: 'overlap', message: '可见前景元素相互遮挡' },
    ],
  });
  expect(snapshot.portraitWarnings).toEqual([
    warning,
    { clipId: 'intro', elementId: 'card', reason: 'overlap', message: '可见前景元素相互遮挡' },
  ]);
  expect(Object.isFrozen(snapshot.portraitWarnings[0])).toBe(true);
  expect(
    WorkbenchSnapshotSchema.safeParse({
      ...emptySnapshot,
      portraitWarnings: [{ ...warning, reason: 'unknown' }],
    }).success,
  ).toBe(false);
});

it.each([
  {
    type: 'create_course',
    directory: '/tmp/synthetic-course',
    title: '缓存原理',
    description: '课程简介',
    styleTemplate: { visualTheme: work.visualTheme, aspectRatio: work.aspectRatio, fps: work.fps },
  },
  { type: 'open_course' },
  { type: 'close_course' },
  {
    type: 'create_course_episode',
    title: '入门',
    relativeDir: '01-入门',
    summary: '概念',
    inheritStyle: false,
  },
  { type: 'open_course_episode', episodeId: 'intro', seekToTick: 120_000 },
  { type: 'apply_course_style' },
  { type: 'scan_course_provenance' },
  { type: 'save_course_style_template', episodeId: 'intro' },
  { type: 'remove_recent_course', path: '/tmp/synthetic-course' },
  { type: 'apply_silent_pacing', cpm: 220 },
  { type: 'align_voice_asr', clipId: 'voice', pluginId: 'whisper', detectSilences: true },
  { type: 'auto_reflow_portrait', clipIds: ['intro'], defaultFit: 'blur_background' },
  {
    type: 'invoke_plugin_media_search',
    pluginId: 'media',
    query: '缓存',
    mediaKind: 'image',
    limit: 20,
  },
  {
    type: 'invoke_plugin_generate_media',
    pluginId: 'gen',
    prompt: '缓存示意图',
    mediaKind: 'image',
    clipId: 'intro',
    params: { transparent: true },
  },
])('保留 $type 的结构化入参', (request) => {
  expect(DesktopRequestSchema.parse(request)).toEqual(request);
});

it.each([
  { type: 'create_course_episode', title: '入门', relativeDir: '../escape' },
  { type: 'open_course_episode', episodeId: 'intro', seekToTick: -1 },
  { type: 'apply_silent_pacing', cpm: 59 },
  { type: 'align_voice_asr', clipId: 'voice', detectSilences: 'yes' },
  { type: 'auto_reflow_portrait', defaultFit: 'stretch' },
  { type: 'invoke_plugin_media_search', pluginId: 'media', query: '缓存', limit: 51 },
  {
    type: 'invoke_plugin_generate_media',
    pluginId: 'gen',
    prompt: '缓存示意图',
    mediaKind: 'font',
  },
])('拒绝 $type 的非法入参', (request) => {
  expect(DesktopRequestSchema.safeParse(request).success).toBe(false);
});

it('重叠人声和短停顿只压低一次背景乐，长停顿后可重新起音', () => {
  expect(
    narrationDuckWindows([
      { startSeconds: 2, endSeconds: 3 },
      { startSeconds: 0.5, endSeconds: 1 },
      { startSeconds: 0, endSeconds: 0.6 },
      { startSeconds: 1.1, endSeconds: 1.2 },
    ]),
  ).toEqual([
    { startSeconds: 0, endSeconds: 1.2 },
    { startSeconds: 2, endSeconds: 3 },
  ]);
});

it('视频代理索引 v2 与快照代理状态严格校验并兼容缺省值', () => {
  const sha = 'a'.repeat(64);
  expect(WorkbenchSnapshotSchema.parse(emptySnapshot).videoProxies).toEqual({});
  const validIndex = {
    version: 2,
    sourceSha256: sha,
    proxySizeBytes: 1024,
    sourceWidthPx: 1920,
    sourceHeightPx: 1080,
    ticksPerSecond: 60_000,
    sourceFrameTicks: [900, 2900, 6900],
  };
  expect(VideoProxyIndexSchema.parse(validIndex)).toEqual(validIndex);
  const validIndexWithProxySha = { ...validIndex, proxySha256: 'b'.repeat(64) };
  expect(VideoProxyIndexSchema.parse(validIndexWithProxySha)).toEqual(validIndexWithProxySha);
  for (const invalid of [
    { ...validIndex, version: 1 },
    { ...validIndex, proxySha256: 'B'.repeat(64) },
    { ...validIndex, proxySha256: 'abc123' },
    { ...validIndex, sourceWidthPx: 0 },
    { ...validIndex, sourceHeightPx: -1 },
    { ...validIndex, sourceFrameTicks: [] },
    { ...validIndex, sourceFrameTicks: [900, 900] },
    { ...validIndex, sourceFrameTicks: [2900, 900] },
  ]) {
    expect(VideoProxyIndexSchema.safeParse(invalid).success).toBe(false);
  }
  expect(ProxyDecodeFailureReportSchema.parse({ assetId: 'vid-1', sourceSha256: sha })).toEqual({
    assetId: 'vid-1',
    sourceSha256: sha,
  });
  for (const invalidReport of [
    { assetId: '', sourceSha256: sha },
    { assetId: 'vid-1', sourceSha256: 'NOT-HEX' },
    { assetId: 'vid-1', sourceSha256: sha, extra: true },
  ]) {
    expect(ProxyDecodeFailureReportSchema.safeParse(invalidReport).success).toBe(false);
  }
  const readyState = {
    status: 'ready' as const,
    sourceSha256: sha,
    sourceWidthPx: 1920,
    sourceHeightPx: 1080,
    frameCount: 3,
  };
  for (const state of [
    { status: 'pending', sourceSha256: sha },
    readyState,
    { status: 'unavailable', sourceSha256: sha, reason: '缺少合规 FFmpeg' },
    { status: 'failed', sourceSha256: sha, reason: '编码失败' },
  ]) {
    expect(VideoProxyStateSchema.parse(state)).toEqual(state);
  }
  expect(VideoProxyStateSchema.safeParse({ status: 'ready', sourceSha256: sha }).success).toBe(
    false,
  );
  const snapshot = WorkbenchSnapshotSchema.parse({
    ...emptySnapshot,
    videoProxies: { 'video-1': readyState },
  });
  expect(snapshot.videoProxies['video-1']).toEqual(readyState);
  expect(Object.isFrozen(snapshot.videoProxies['video-1'])).toBe(true);
});

it('旧配置默认未配置内置导演，预设可省略地址，自定义必须填写有效接口', () => {
  expect(AppConfigSchema.parse({ preferredAgent: { id: 'pi', command: 'pi-acp' } })).toMatchObject({
    preferredAgent: { id: 'pi', command: 'pi-acp', args: [] },
  });
  expect(AppConfigSchema.parse({}).builtinDirector).toBeUndefined();
  const config = { provider: 'qwen', model: 'qwen3.7-plus' };
  expect(AppConfigSchema.parse({ builtinDirector: config }).builtinDirector).toEqual(config);
  for (const invalid of [
    { ...config, provider: 'openai_compatible' },
    { ...config, supportsImages: true },
    {
      provider: 'deepseek',
      model: 'deepseek-flash',
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'legacy-key',
    },
    { ...config, baseUrl: 'https://wrong.example' },
    { ...config, provider: 'openai_compatible', baseUrl: 'https://user:password@host.example/v1' },
    { ...config, provider: 'openai_compatible', baseUrl: 'https://host.example/v1?key=secret' },
  ]) {
    expect(AppConfigSchema.parse({ builtinDirector: invalid, uiTheme: 'light' })).toMatchObject({
      builtinDirector: undefined,
      uiTheme: 'light',
    });
    expect(
      DesktopRequestSchema.safeParse({ type: 'test_builtin_director', config: invalid }).success,
    ).toBe(false);
  }
  expect(
    WorkbenchSnapshotSchema.safeParse({
      ...emptySnapshot,
      builtinDirector: {
        ...config,
        apiKeyConfigured: true,
        supportsImages: false,
        apiKey: 'should-never-cross',
      },
    }).success,
  ).toBe(false);
});
