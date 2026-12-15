import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppConfigSchema, BuiltinProviderAccountSchema } from '@linetest/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { migrateLegacyBuiltinDirectorConfig } from '../config/builtin-provider-migration.js';
import { AppConfigStore } from '../config/config-store.js';

const legacy = { provider: 'deepseek', model: 'test-model', apiKey: 'synthetic-secret' };
const speech = { mcp_speech: { enabled: true, settings: { command: 'python' } } };
const roots: string[] = [];

function fixture(raw: unknown) {
  const root = mkdtempSync(join(tmpdir(), 'lt-builtin-migration-'));
  roots.push(root);
  const store = new AppConfigStore(root);
  writeFileSync(store.path, JSON.stringify(raw));
  return store;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it.each([
  ['deepseek', 'DeepSeek'],
  ['openai', 'OpenAI'],
  ['anthropic', 'Anthropic'],
  ['google', 'Google Gemini'],
  ['other/provider', 'other/provider'],
])('迁移 %s 的账号、密钥和默认路由，仍允许旧工作台读取', (provider, name) => {
  const builtinDirector = { ...legacy, provider };
  const config = AppConfigSchema.parse({ builtinDirector });
  const result = migrateLegacyBuiltinDirectorConfig(config);
  expect(result.status).toBe('migrated');
  const id = 'migrated-builtin-' + provider.replace('/', '-');
  expect(result.config.builtinProviders).toEqual([
    {
      id,
      name,
      provider,
      enabled: true,
      enabledModelIds: [legacy.model],
      apiKey: legacy.apiKey,
      customModels: [],
    },
  ]);
  expect(result.config.builtinRouting).toEqual({
    defaultModel: { providerId: id, modelId: legacy.model },
    visionModel: 'auto',
  });
  expect(result.config.builtinDirector).toEqual(builtinDirector);
  expect(config.builtinProviders).toEqual([]);
  expect(migrateLegacyBuiltinDirectorConfig(result.config)).toEqual({
    status: 'noop',
    config: result.config,
  });
});

it.each([true, undefined])('兼容网关保留根地址和图片能力 %s，不虚构密钥', (supportsImages) => {
  const builtinDirector = {
    provider: 'openai_compatible',
    model: 'local',
    baseUrl: 'http://localhost:1234/v1',
    supportsImages,
  };
  const result = migrateLegacyBuiltinDirectorConfig(AppConfigSchema.parse({ builtinDirector }));
  expect(result.config.builtinProviders).toEqual([
    {
      id: 'migrated-builtin-openai_compatible',
      provider: 'openai_compatible',
      name: '自定义兼容接口',
      apiFormat: 'openai-completions',
      enabled: true,
      baseUrl: builtinDirector.baseUrl,
      enabledModelIds: ['local'],
      customModels: [
        {
          id: 'local',
          supportsImages: supportsImages ?? false,
          reasoning: false,
          contextWindow: 128_000,
        },
      ],
    },
  ]);
  expect(result.config.builtinProviders[0]).not.toHaveProperty('apiKey');
});

it('无旧配置或已有用户自建池时原样返回，填充空池也不覆盖已有路由', () => {
  const builtinRouting = {
    defaultModel: { providerId: 'existing', modelId: 'chosen', thinkingLevel: 'high' },
    visionModel: null,
    sameProviderFallbackModelId: 'fallback',
  };
  const account = BuiltinProviderAccountSchema.parse({
    id: 'existing',
    name: '自建',
    provider: 'openai',
  });
  for (const config of [
    AppConfigSchema.parse({}),
    AppConfigSchema.parse({ builtinDirector: legacy, builtinProviders: [account], builtinRouting }),
  ]) {
    const result = migrateLegacyBuiltinDirectorConfig(config);
    expect(result.status).toBe('noop');
    expect(result.config).toBe(config);
  }
  const config = AppConfigSchema.parse({ builtinDirector: legacy, builtinRouting });
  expect(migrateLegacyBuiltinDirectorConfig(config).config.builtinRouting).toEqual(builtinRouting);
});

it('旧厂商不符合新账号约束时原文件不变，提示不含密钥', () => {
  const raw = { builtinDirector: { ...legacy, provider: 'custom' } };
  const store = fixture(raw);
  const result = store.readWithMigration();
  expect(result.migrated).toBe(false);
  expect(result.warning).toContain('内置导演');
  expect(result.warning).not.toContain(legacy.apiKey);
  expect(result.config.builtinDirector).toEqual(raw.builtinDirector);
  expect(readFileSync(store.path, 'utf8')).toBe(JSON.stringify(raw));
});

it.each([true, false])(
  '与语音迁移或清理合并为一次原子写入（启用语音 %s），重复读取不写盘',
  (enabled) => {
    const store = fixture({
      builtinDirector: legacy,
      plugins: enabled ? speech : { mcp_speech: { enabled, settings: {} } },
    });
    const write = vi.spyOn(store, 'write');
    const first = store.readWithMigration();
    expect(first.migrated).toBe(true);
    expect(first.warning).toBeUndefined();
    expect(first.config.plugins).not.toHaveProperty('mcp_speech');
    expect(first.config.speechProfiles).toHaveLength(enabled ? 1 : 0);
    expect(first.config.builtinProviders).toHaveLength(1);
    expect(first.config.builtinDirector).toEqual(legacy);
    expect(JSON.parse(readFileSync(store.path, 'utf8'))).toEqual(first.config);
    expect(readdirSync(store.configDir)).toEqual(['config.json']);
    if (process.platform !== 'win32') expect(statSync(store.path).mode & 0o777).toBe(0o600);
    expect(store.readWithMigration()).toEqual({ migrated: false, config: first.config });
    expect(write).toHaveBeenCalledOnce();
  },
);

it('单项校验失败仍写回另一项成功迁移，失败项保留且不泄露凭据', () => {
  const plugins = { mcp_speech: { enabled: true, settings: { args: 'synthetic-arg' } } };
  const store = fixture({ builtinDirector: legacy, plugins });
  const result = store.readWithMigration();
  expect(result.warning).toContain('本地 MCP 语音');
  expect(result.warning).not.toContain('synthetic-arg');
  expect(result.config.builtinProviders).toHaveLength(1);
  expect(store.read().plugins).toEqual(plugins);
  expect(store.readWithMigration().migrated).toBe(false);
});

it('写回失败时两项一起回退，异常详情不进入提示', () => {
  const raw = { builtinDirector: legacy, plugins: speech };
  const store = fixture(raw);
  vi.spyOn(store, 'write').mockImplementation(() => {
    throw new Error(legacy.apiKey);
  });
  const result = store.readWithMigration();
  expect(result.migrated).toBe(false);
  expect(result.config).toEqual(AppConfigSchema.parse(raw));
  expect(result.warning).toContain('写回新配置文件失败');
  expect(result.warning).not.toContain(legacy.apiKey);
  expect(readFileSync(store.path, 'utf8')).toBe(JSON.stringify(raw));
});
