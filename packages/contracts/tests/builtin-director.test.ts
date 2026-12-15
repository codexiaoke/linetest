import { expect, it } from 'vitest';
import {
  AcpSessionSchema,
  AppConfigSchema,
  BackgroundWorkSummarySchema,
  BuiltinDirectorRoutingSchema,
  BuiltinDirectorToolSchemas,
  BuiltinProviderAccountSchema,
  BuiltinProviderSummarySchema,
  DesktopRequestSchema,
  VideoToolSchemas,
  WebResearchConfigSchema,
  WorkbenchSnapshotSchema,
  type BuiltinDirectorToolName,
  type DesktopRequest,
} from '../src/index.js';
import { emptySnapshot } from './fixtures.js';

const provider = {
  id: 'gw',
  provider: 'openai_compatible',
  name: '本地网关',
  baseUrl: 'http://localhost:8080/v1',
};
const model = { id: 'deepseek', supportsImages: false, reasoning: true, contextWindow: 128000 };
const ref = { providerId: provider.id, modelId: model.id };
const routing = {
  defaultModel: { ...ref, thinkingLevel: 'max' },
  visionModel: null,
  sameProviderFallbackModelId: 'small',
} as const;

it('厂商账号复用旧接口和凭据校验，公开摘要与快照都拒绝明文密钥', () => {
  const account = BuiltinProviderAccountSchema.parse({
    ...provider,
    apiKey: 'test-key',
    apiFormat: 'openai-completions',
    compat: { reasoningContentField: true },
    customModels: [model],
  });
  expect(account).toMatchObject({
    enabled: true,
    enabledModelIds: [],
    compat: { reasoningContentField: true },
    customModels: [model],
  });
  const summary = { ...provider, apiKeyConfigured: true };
  expect(BuiltinProviderSummarySchema.parse(summary)).toMatchObject({
    ...summary,
    customModels: [],
  });
  const unsafe = { ...account, apiKeyConfigured: true };
  expect(BuiltinProviderSummarySchema.safeParse(unsafe).success).toBe(false);
  expect(
    WorkbenchSnapshotSchema.safeParse({ ...emptySnapshot, builtinProviders: [unsafe] }).success,
  ).toBe(false);
  expect(
    BuiltinProviderAccountSchema.parse({ id: 'a', provider: 'deepseek', name: '官方' }).enabled,
  ).toBe(true);
  for (const baseUrl of ['https://api.example/v1', 'http://[::1]/v1', 'http://127.0.0.1']) {
    expect(BuiltinProviderAccountSchema.parse({ ...provider, baseUrl }).baseUrl).toBe(baseUrl);
  }
  for (const patch of [
    { baseUrl: undefined },
    { provider: 'custom', baseUrl: undefined },
    { baseUrl: 'http://remote.example' },
    { baseUrl: 'https://api.example?secret=key' },
    { baseUrl: 'https://user:secret@api.example' },
    { apiKey: 'bad key' },
    { apiFormat: 'invalid' },
    { compat: { reasoningContentField: 1 } },
    { customModels: [{ ...model, contextWindow: 0 }] },
  ])
    expect(BuiltinProviderAccountSchema.safeParse({ ...provider, ...patch }).success).toBe(false);
});

it('路由区分自动、禁用和指定视觉模型，同厂商备用只接受模型标识', () => {
  expect(BuiltinDirectorRoutingSchema.parse({})).toEqual({ visionModel: 'auto' });
  expect(BuiltinDirectorRoutingSchema.parse(routing)).toEqual(routing);
  expect(
    BuiltinDirectorRoutingSchema.parse({ visionModel: ref, sameProviderFallbackModelId: null })
      .visionModel,
  ).toEqual(ref);
  expect(
    BuiltinDirectorRoutingSchema.safeParse({ defaultModel: { ...ref, thinkingLevel: 'other' } })
      .success,
  ).toBe(false);
  expect(BuiltinDirectorRoutingSchema.safeParse({ sameProviderFallbackModelId: ref }).success).toBe(
    false,
  );
});

it('旧版单厂商配置与快照可继续读取，新增配置独立回退且保留显式关闭', () => {
  const builtinDirector = { provider: 'deepseek', model: 'deepseek-chat' };
  expect(WebResearchConfigSchema.parse({})).toEqual({ enabled: true });
  for (const config of [
    {},
    { builtinProviders: [{}], builtinRouting: { visionModel: true }, webResearch: null },
  ]) {
    const parsed = AppConfigSchema.parse({ ...config, builtinDirector, uiTheme: 'light' });
    expect(parsed).toMatchObject({
      builtinDirector,
      uiTheme: 'light',
      builtinProviders: [],
      webResearch: { enabled: true },
    });
    expect(parsed.builtinRouting).toBeUndefined();
  }
  const settings = { builtinRouting: routing, webResearch: { enabled: false } };
  expect(AppConfigSchema.parse({ ...settings, builtinProviders: [provider] })).toMatchObject({
    ...settings,
    builtinProviders: [provider],
  });
  expect(WorkbenchSnapshotSchema.parse(emptySnapshot)).toMatchObject({
    builtinProviders: [],
    backgroundWorks: [],
    webResearch: { enabled: true },
  });
  expect(
    WorkbenchSnapshotSchema.parse({
      ...emptySnapshot,
      ...settings,
      builtinProviders: [{ ...provider, apiKeyConfigured: false }],
    }),
  ).toMatchObject(settings);
});

it('内置原生工具与 ACP 视频工具隔离，严格检查计划、搜索数量和 HTTPS 抓取边界', () => {
  const tools = BuiltinDirectorToolSchemas;
  const names: BuiltinDirectorToolName[] = ['update_plan', 'web_search', 'web_fetch'];
  expect(Object.keys(tools)).toEqual(names);
  for (const name of names) expect(VideoToolSchemas).not.toHaveProperty(name);
  const entries = [{ content: '取资料', status: 'in_progress' }];
  expect(tools.update_plan.input.parse({ entries })).toEqual({ entries });
  expect(tools.update_plan.input.safeParse({ entries: [{ status: 'new' }] }).success).toBe(false);
  expect(tools.update_plan.output.parse({ updated: true, count: 1 }).count).toBe(1);
  expect(tools.update_plan.output.safeParse({ updated: false, count: 0 }).success).toBe(false);
  const url = 'https://example.test/doc';
  const result = { title: '来源', url, snippet: '摘录', publishedAt: '2026-01-01' };
  expect(tools.web_search.input.parse({ query: '搜索', count: 20 }).count).toBe(20);
  expect(tools.web_search.output.parse({ provider: 'test', results: [result] }).results).toEqual([
    result,
  ]);
  for (const patch of [{ query: '' }, { query: 'a'.repeat(129) }, { count: 0 }, { count: 21 }]) {
    expect(tools.web_search.input.safeParse({ query: '关键词', ...patch }).success).toBe(false);
  }
  for (const maxChars of [500, 40000])
    expect(tools.web_fetch.input.parse({ url, maxChars }).url).toBe(url);
  for (const patch of [
    { url: 'http://example.test' },
    { url: 'https://a:b@example.test' },
    { maxChars: 499 },
    { maxChars: 40001 },
  ]) {
    expect(tools.web_fetch.input.safeParse({ url, ...patch }).success).toBe(false);
  }
  const page = { url, sourceUrl: url, title: '标题', markdown: '# 标题', truncated: false };
  expect(tools.web_fetch.output.parse(page)).toEqual(page);
});

it('后台摘要进度不得溢出，实际上下文用量可超窗', () => {
  const summary = {
    workDirectory: '/test',
    workId: 'a',
    title: '作品',
    status: 'waiting_user',
    stageLabel: '等待确认',
    pendingCardCount: 1,
    exportProgress: 0.25,
    updatedAt: '2026-12-15',
  };
  const usage = {
    inputTokens: 110,
    outputTokens: 10,
    cacheReadTokens: 5,
    cacheWriteTokens: 1,
    contextTokens: 120,
    contextWindow: 100,
    contextUsedRatio: 1.2,
    ...ref,
  };
  const session = {
    ...emptySnapshot.session,
    usage,
    queuedSteerCount: 2,
    runningConversationId: 'bg',
  };
  const snapshot = WorkbenchSnapshotSchema.parse({
    ...emptySnapshot,
    session,
    backgroundWorks: [summary],
  });
  expect(snapshot.session).toMatchObject(session);
  expect(snapshot.backgroundWorks).toEqual([summary]);
  for (const patch of [{ exportProgress: 1.1 }, { pendingCardCount: -1 }, { status: 'other' }])
    expect(BackgroundWorkSummarySchema.safeParse({ ...summary, ...patch }).success).toBe(false);
  for (const patch of [
    { queuedSteerCount: -1 },
    { usage: { ...usage, contextUsedRatio: -1 } },
    { usage: { ...usage, inputTokens: 1.5 } },
  ])
    expect(AcpSessionSchema.safeParse({ ...session, ...patch }).success).toBe(false);
});

it('九个新增 IPC 分支校验结构，窄桥调用方可以省略有默认值的字段', () => {
  const requests: DesktopRequest[] = [
    { type: 'save_builtin_provider', provider, preserveSecret: true },
    { type: 'delete_builtin_provider', providerId: provider.id },
    { type: 'test_builtin_provider', provider, modelId: model.id, preserveSecret: true },
    { type: 'fetch_builtin_provider_models', provider, preserveSecret: false },
    { type: 'save_builtin_routing', routing },
    { type: 'save_web_research_config', config: {} },
    { type: 'steer_prompt', text: '缩短开场' },
    { type: 'compact_session' },
    { type: 'cancel_background_work', workDirectory: '/test' },
  ];
  for (const req of requests) {
    expect(DesktopRequestSchema.parse(req)).toMatchObject(req);
    expect(DesktopRequestSchema.safeParse({ ...req, extra: true }).success).toBe(false);
  }
  expect(DesktopRequestSchema.safeParse({ type: 'steer_prompt', text: '' }).success).toBe(false);
  expect(
    DesktopRequestSchema.safeParse({ type: 'cancel_background_work', workDirectory: ' ' }).success,
  ).toBe(false);
});
