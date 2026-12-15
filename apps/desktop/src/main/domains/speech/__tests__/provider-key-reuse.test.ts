import { expect, it, vi } from 'vitest';
import {
  AppConfigSchema,
  SpeechProfileSchema,
  type BuiltinProviderAccount,
  type SpeechProfile,
} from '@linetest/contracts';
import { OPENAI_SPEECH_PLUGIN_ID, PluginHost } from '../../plugins/index.js';
import {
  CLOUD_ASR_PRESETS,
  resolveReusableSpeechKey,
} from '../tts/providers/provider-key-reuse.js';
import {
  summarizeSpeechProfile,
  summarizeSpeechProfileForAcp,
  synthesizeWithSpeechGateway,
} from '../tts/speech-gateway.js';
import { withSavedSpeechProfile } from '../tts/speech-service.js';

const key = 'synthetic-private-key';
const otherKey = 'other-private-key';
const providerAccountId = 'selected';

function account(
  provider: string,
  overrides: Partial<BuiltinProviderAccount> = {},
): BuiltinProviderAccount {
  return {
    id: providerAccountId,
    provider,
    name: '含敏感信息的名称-' + key,
    enabled: true,
    apiKey: key,
    enabledModelIds: [],
    customModels: [],
    ...overrides,
  };
}

function input(provider: string, overrides: Partial<BuiltinProviderAccount> = {}) {
  return {
    accounts: [account(provider, { id: 'other', apiKey: otherKey }), account(provider, overrides)],
    providerAccountId,
    existingProfiles: [],
  };
}

function expectSafeError(run: () => unknown, expected: string) {
  let failure: unknown;
  try {
    run();
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(Error);
  if (!(failure instanceof Error)) throw new Error('预期密钥复用失败');
  expect(failure.message).toContain(expected);
  expect(failure.message).not.toContain(key);
  expect(failure.message).not.toContain(otherKey);
  expect(failure.cause).toBeUndefined();
}

it.each([
  ['dashscope', 'dashscope_cosyvoice'],
  ['aliyun', 'dashscope_cosyvoice'],
  ['alibaba', 'dashscope_cosyvoice'],
  ['alibaba-cn', 'dashscope_cosyvoice'],
  ['bailian', 'dashscope_cosyvoice'],
  ['qwen', 'dashscope_cosyvoice'],
  ['openai', 'openai_compat'],
  ['doubao', 'doubao_tts'],
  ['volcengine', 'doubao_tts'],
  ['ark', 'doubao_tts'],
  ['minimax', 'minimax_tts'],
  ['minimax-cn', 'minimax_tts'],
] as const)('%s 只复用明确选中的账号到 %s，工作台与导演摘要均不含密钥', (provider, driver) => {
  const req = input(provider);
  const profile = resolveReusableSpeechKey({ ...req, target: 'tts', profileId: 'chosen' });
  expect(profile).toMatchObject({
    driver,
    enabled: true,
    id: 'chosen',
    apiKey: key,
    ...(provider === 'minimax-cn' && { site: 'cn' }),
  });
  expect(profile.appId).toBeUndefined();
  expect(profile.accessToken).toBeUndefined();
  expect(profile.name).not.toContain(key);
  const config = AppConfigSchema.parse({ builtinProviders: req.accounts });
  const saved = withSavedSpeechProfile(config, SpeechProfileSchema.parse(profile), false);
  expect(saved.config.speechProfiles).toEqual([profile]);
  expect(config.speechProfiles).toEqual([]);
  const summary = summarizeSpeechProfile(profile);
  expect(summary).toMatchObject({ driver, configured: true, hasSecret: true });
  expect(summary).not.toHaveProperty('apiKey');
  const publicData = JSON.stringify([summary, summarizeSpeechProfileForAcp(profile, [profile])]);
  expect(publicData).not.toContain(key);
  expect(publicData).not.toContain(otherKey);
});

it.each([
  ['dashscope', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen3-asr-flash'],
  ['aliyun', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen3-asr-flash'],
  ['bailian', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen3-asr-flash'],
  ['siliconflow', 'https://api.siliconflow.cn/v1', 'FunAudioLLM/SenseVoiceSmall'],
  ['groq', 'https://api.groq.com/openai/v1', 'whisper-large-v3-turbo'],
  ['openai', 'https://api.openai.com/v1', 'gpt-4o-mini-transcribe'],
] as const)(
  '%s 生成可直接保存的云端识别补丁，插件只公开地址和模型',
  (provider, baseUrl, asrModel) => {
    const patch = resolveReusableSpeechKey({ ...input(provider), target: 'asr' });
    expect(patch).toEqual({ enabled: true, settings: { apiKey: key, baseUrl, asrModel } });
    const config = AppConfigSchema.parse({ plugins: { [OPENAI_SPEECH_PLUGIN_ID]: patch } });
    const host = new PluginHost(config.plugins);
    try {
      expect(host.speechEndpoint()?.href).toBe(baseUrl + '/audio/transcriptions');
      const summary = host.summaries().find(({ id }) => id === OPENAI_SPEECH_PLUGIN_ID);
      expect(summary).toMatchObject({ hasSecret: true, publicSettings: { asrModel } });
      expect(JSON.stringify([summary, CLOUD_ASR_PRESETS])).not.toContain(key);
    } finally {
      host.dispose();
    }
  },
);

it.each([
  [
    'openai',
    'https://api.openai.com/v1/chat/completions',
    'https://api.openai.com/v1/audio/speech',
  ],
  ['minimax', undefined, 'https://api.minimax.io/v1/t2a_v2'],
  ['minimax', 'https://api.minimaxi.com/anthropic', 'https://api.minimaxi.com/v1/t2a_v2'],
  [
    'doubao',
    'https://ark.cn-beijing.volces.com/api/v3',
    'https://openspeech.bytedance.com/api/v3/tts/unidirectional',
  ],
  [
    'aliyun',
    'https://dashscope.aliyuncs.com/compatible-mode/v1',
    'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer',
  ],
] as const)(
  '%s 通过原配音网关发送到官方地址，拒绝将服务端错误带到界面',
  async (provider, baseUrl, url) => {
    const profile = resolveReusableSpeechKey({ ...input(provider, { baseUrl }), target: 'tts' });
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(key, { status: 401 }));
    await expect(synthesizeWithSpeechGateway({ profile, text: '试听' }, { fetch })).rejects.toThrow(
      '密钥无效',
    );
    const [target, init] = fetch.mock.calls[0] ?? [];
    expect(String(target)).toBe(url);
    expect(init?.redirect).toBe('error');
    const headers = new Headers(init?.headers);
    if (provider === 'doubao') expect(headers.get('X-Api-Key')).toBe(key);
    else expect(headers.get('authorization')).toBe('Bearer ' + key);
  },
);

it.each(['tts', 'asr'] as const)('%s 仅允许明确选定的唯一、启用且有密钥的账号', (target) => {
  const req = { ...input('openai'), target };
  expectSafeError(() => resolveReusableSpeechKey({ ...req, providerAccountId: key }), '找不到');
  expectSafeError(
    () => resolveReusableSpeechKey({ ...req, accounts: [account('openai'), account('openai')] }),
    '重复',
  );
  expectSafeError(
    () => resolveReusableSpeechKey({ ...input('openai', { enabled: false }), target }),
    '停用',
  );
  for (const apiKey of [undefined, '', '  ', key + '\ninvalid']) {
    expectSafeError(
      () => resolveReusableSpeechKey({ ...input('openai', { apiKey }), target }),
      '密钥',
    );
  }
  for (const provider of ['anthropic', 'deepseek', 'constructor', '__proto__', key]) {
    expectSafeError(() => resolveReusableSpeechKey({ ...input(provider), target }), '不支持');
  }
});

it.each(['tts', 'asr'] as const)(
  '%s 不向不同主机、端口或协议转发密钥，不接受含凭据的地址',
  (target) => {
    for (const baseUrl of [
      'https://api.openai.com.invalid/v1',
      'https://api.openai.com:444/v1',
      'https://gateway.example/v1',
      'http://localhost:8080/v1',
      'https://' + key + '@api.openai.com/v1',
      'https://api.openai.com/v1?key=' + key,
    ]) {
      expectSafeError(
        () => resolveReusableSpeechKey({ ...input('openai', { baseUrl }), target }),
        '接口',
      );
    }
  },
);

it('识别与配音的厂商白名单相互独立，识别授权不能附带配音档', () => {
  for (const provider of ['groq', 'siliconflow']) {
    expectSafeError(() => resolveReusableSpeechKey({ ...input(provider), target: 'tts' }), '配音');
  }
  for (const provider of ['doubao', 'ark', 'volcengine', 'minimax']) {
    expectSafeError(() => resolveReusableSpeechKey({ ...input(provider), target: 'asr' }), '识别');
  }
  expectSafeError(
    () => resolveReusableSpeechKey({ ...input('openai'), target: 'asr', profileId: key }),
    '配音',
  );
});

it('缺省创建不冲突的新档，只有显式选择同厂商官方配置时才替换密钥', () => {
  const req = { ...input('openai'), target: 'tts' } as const;
  const existing = {
    ...resolveReusableSpeechKey(req),
    voice: 'alloy',
    apiKey: otherKey,
    enabled: false,
  };
  const existingProfiles = [existing];
  const added = resolveReusableSpeechKey({ ...req, existingProfiles });
  expect(added.id).not.toBe(existing.id);
  const updated = resolveReusableSpeechKey({ ...req, existingProfiles, profileId: existing.id });
  expect(updated).toEqual({ ...existing, apiKey: key });
  expect(existing.apiKey).toBe(otherKey);
  expectSafeError(() => resolveReusableSpeechKey({ ...req, profileId: key }), '标识');
});

it('不能把密钥注入已有的自定义服务、同源非官方路径、跨站点或旧版鉴权配置', () => {
  const reject = (provider: string, previous: SpeechProfile, message = '接口') =>
    expectSafeError(
      () =>
        resolveReusableSpeechKey({
          ...input(provider),
          target: 'tts',
          profileId: previous.id,
          existingProfiles: [previous],
        }),
      message,
    );
  const profile = resolveReusableSpeechKey({ ...input('openai'), target: 'tts' });
  reject('minimax', profile, '不匹配');
  reject('openai', { ...profile, baseUrl: 'https://evil.example/v1' });
  reject('openai', { ...profile, baseUrl: 'https://api.openai.com/v1/chat/completions' });
  reject('minimax', { ...profile, driver: 'minimax_tts', baseUrl: undefined, site: 'cn' });
  reject('ark', { ...profile, driver: 'doubao_tts', baseUrl: undefined, accessToken: otherKey });
});
