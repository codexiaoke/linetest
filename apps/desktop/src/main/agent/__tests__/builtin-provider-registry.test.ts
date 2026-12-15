import { expect, it } from 'vitest';
import { BuiltinProviderAccountSchema, SessionConfigItemSchema } from '@linetest/contracts';
import {
  ProviderRegistry,
  bindProviderAccount,
  validateBuiltinRouting,
} from '../builtin/engine/provider-registry.js';
import { createRedactor } from '../builtin/engine/redaction.js';
import type { BuiltinCatalog } from '../builtin/builtin-provider-catalog.js';

const model = {
  id: 'text',
  name: '文字',
  reasoning: true,
  supportsImages: false,
  contextWindow: 16000,
};
const picture = { ...model, id: 'vision', name: '图片', supportsImages: true, reasoning: false };
const catalog: BuiltinCatalog = {
  piVersion: '1.9.0',
  generatedAt: new Date().toISOString(),
  providers: [
    {
      id: 'deepseek',
      name: '官方',
      group: 'domestic',
      keyEnv: 'DEEPSEEK_API_KEY',
      models: [model, picture],
    },
  ],
};
const official = BuiltinProviderAccountSchema.parse({
  provider: 'deepseek',
  name: '官方',
  id: 'primary',
  apiKey: 'sk-primary-secret',
});
const custom = BuiltinProviderAccountSchema.parse({
  provider: 'openai_compatible',
  name: '网关',
  id: 'router',
  apiKey: 'sk-second-secret',
  apiFormat: 'openai-completions',
  baseUrl: 'https://gateway.invalid/v1/',
  compat: { reasoningContentField: true },
  customModels: [{ ...picture, id: 'org/vision' }, model],
});
const defaultModel = { providerId: 'primary', modelId: 'text', thinkingLevel: 'high' as const };
const config = {
  builtinProviders: [custom, official],
  builtinRouting: {
    defaultModel,
    visionModel: 'auto' as const,
    sameProviderFallbackModelId: 'vision',
  },
};

it('默认、视觉与同账号备用模型独立解析，模型 ID 内可含斜杠', () => {
  const registry = new ProviderRegistry(config, catalog);
  expect(registry.main.config).toMatchObject({
    model: 'text',
    thinkingLevel: 'high',
    fallbackModelId: 'vision',
  });
  expect(registry.vision).toMatchObject({ providerId: 'primary', modelId: 'vision' });
  const options = registry.configs().map((item) => SessionConfigItemSchema.parse(item));
  expect(options[0]?.options.map((item) => item.id)).toEqual([
    'router/org/vision',
    'router/text',
    'primary/text',
    'primary/vision',
  ]);
  expect(JSON.stringify(options)).not.toContain('secret');
  registry.configure('thought_level', 'max');
  expect(registry.main.config.thinkingLevel).toBe('max');
  registry.configure('model', 'router/org/vision');
  expect(registry.main.config).toMatchObject({
    model: 'org/vision',
    customModel: { supportsImages: true },
    apiKey: custom.apiKey,
  });
  expect(registry.main.config.fallbackModelId).toBeUndefined();
  expect(registry.configs()).toHaveLength(1);
  expect(() => registry.configure('thought_level', 'low')).toThrow();
  expect(() => registry.configure('model', 'router/missing')).toThrow();
});

it('视觉可关闭、显式指定或跨启用账号选择，备用模型不能跨账号', () => {
  const accounts = [{ ...official, enabledModelIds: ['text'] }, custom];
  const settings = {
    builtinProviders: accounts,
    builtinRouting: { defaultModel, visionModel: 'auto' as const },
  };
  expect(new ProviderRegistry(settings, catalog).vision?.modelId).toBe('org/vision');
  expect(
    new ProviderRegistry(
      { ...settings, builtinRouting: { defaultModel, visionModel: null } },
      catalog,
    ).vision,
  ).toBeUndefined();
  const visionModel = { providerId: 'router', modelId: 'org/vision' };
  expect(
    new ProviderRegistry({ builtinProviders: accounts, builtinRouting: { visionModel } }, catalog)
      .vision?.providerId,
  ).toBe('router');
  expect(
    new ProviderRegistry(
      { ...settings, builtinProviders: [accounts[0] ?? official, { ...custom, enabled: false }] },
      catalog,
    ).vision,
  ).toBeUndefined();
  expect(() =>
    validateBuiltinRouting(
      { ...settings, builtinRouting: { visionModel, sameProviderFallbackModelId: 'org/vision' } },
      catalog,
    ),
  ).toThrow('同一账号');
  expect(() =>
    validateBuiltinRouting({ ...settings, builtinProviders: [custom] }, catalog),
  ).toThrow('未找到');
  // 运行期构造对空账号池、默认模型漂移和单条坏账号保持容错，避免阻断打开作品。
  const empty = new ProviderRegistry({}, catalog);
  expect(empty.hasModels).toBe(false);
  expect(empty.configs()).toEqual([]);
  expect(() => empty.main).toThrow('尚未配置');
  const drifted = new ProviderRegistry(
    {
      builtinProviders: [
        { ...official, provider: 'openai', apiKey: 'bad-subscription-token' },
        custom,
      ],
      builtinRouting: { defaultModel, visionModel: 'auto', sameProviderFallbackModelId: 'missing' },
    },
    catalog,
  );
  expect(drifted.hasModels).toBe(true);
  expect(drifted.main.providerId).toBe('router');
  expect(drifted.main.config.fallbackModelId).toBeUndefined();
});
it('旧单厂商配置沿用目录能力', () => {
  const registry = new ProviderRegistry(
    { builtinDirector: { provider: 'deepseek', model: 'vision', apiKey: 'sk-test-secret' } },
    catalog,
  );
  expect(registry.main).toMatchObject({ modelId: 'vision', supportsImages: true });
});
it('密钥只复用于同账号完整地址，拒绝订阅令牌和公开字段泄密', () => {
  const next = { ...custom, apiKey: undefined, baseUrl: 'https://gateway.invalid/v1' };
  expect(bindProviderAccount(next, custom).apiKey).toBe(custom.apiKey);
  for (const patch of [
    { provider: 'custom' },
    { baseUrl: 'https://gateway.invalid/v2' },
    { id: 'other' },
  ]) {
    expect(() => bindProviderAccount({ ...next, ...patch }, custom)).toThrow('重新输入');
  }
  for (const patch of [
    { provider: 'openai', apiKey: 'subscription' },
    { apiKey: 'sk-ant-oat-synthetic' },
    { name: 'sk-second-secret' },
  ]) {
    expect(() => bindProviderAccount({ ...custom, ...patch })).toThrow('Key');
  }
});
it('跨账号明文、JSON 和 URL 转义密钥连同旧账号及插件秘密一起隐藏', () => {
  const key = 'sk-"/+\\x';
  const redact = createRedactor(
    { ...config, builtinDirector: { provider: 'openai', model: 'old', apiKey: key } },
    (text) => text.replaceAll('plugin-secret', '隐藏'),
  );
  const nested = redact.tree({
    [key]: [
      key,
      JSON.stringify(key),
      encodeURIComponent(key),
      'sk-primary-secret',
      'sk-second-secret',
      'plugin-secret',
    ],
  });
  expect(JSON.stringify(nested)).not.toMatch(/sk-|secret/);
  expect(redact.error(new Error('sk-second-secret')).message).toBe('[已隐藏]');
});
