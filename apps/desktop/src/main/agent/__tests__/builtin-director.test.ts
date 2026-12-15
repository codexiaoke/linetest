import { mkdtempSync, mkdirSync, rmSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { BUILTIN_DIRECTOR, AGENT_PRESETS } from '@linetest/contracts';
import { WorkbenchHostController } from '../../workbench/workbench-controller.js';
import { AppConfigStore } from '../../infra/config/config-store.js';
import {
  builtinAvailability,
  builtinFiles,
  prepareBuiltinProfile,
} from '../builtin/builtin-director.js';

import { builtinSystemEnvironment } from '../acp/agent-process.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const catalog = {
  piVersion: '1.9.0',
  generatedAt: '2026-12-09T20:50:41.618Z',
  providers: [
    {
      id: 'anthropic',
      name: 'Anthropic',
      group: 'international' as const,
      keyEnv: 'ANTHROPIC_API_KEY',
      models: [
        {
          id: 'test-vision',
          name: '合成模型',
          supportsImages: true,
          contextWindow: 32_000,
          reasoning: false,
        },
      ],
    },
  ],
};

function createBundle(root: string) {
  for (const path of [
    'acp-adapters/pi-acp.mjs',
    'builtin-agent/protect-history.ts',
    'builtin-agent/connection-probe.mjs',
    'builtin-agent/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js',
  ]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), '');
  }
  return join(root, 'builtin-agent/provider-catalog.json');
}

it('随包适配器、Pi 和落盘脱敏扩展齐全后按是否配置 Key 诊断', () => {
  const root = mkdtempSync(join(tmpdir(), 'lt-builtin-files-'));
  const adapters = join(root, 'acp-adapters');
  const config = { provider: 'kimi' as const, model: 'kimi-k3', apiKey: 'synthetic-key' };
  try {
    const path = createBundle(root);
    for (const invalid of [
      undefined,
      '{}',
      'invalid json',
      JSON.stringify({ ...catalog, providers: [] }),
    ]) {
      if (invalid !== undefined) writeFileSync(path, invalid);
      expect(builtinAvailability(config, Boolean(builtinFiles(adapters))).status).toBe(
        'missing_bundle',
      );
    }
    writeFileSync(path, JSON.stringify(catalog));
    expect(builtinAvailability(undefined, Boolean(builtinFiles(adapters))).status).toBe(
      'missing_key',
    );
    expect(builtinAvailability(config, Boolean(builtinFiles(adapters))).status).toBe('ready');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('保存、连接测试和读取旧 Key 使用同一地址绑定，厂商错误与快照均脱敏', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lt-builtin-config-'));
  const store = new AppConfigStore(root);
  const host = new WorkbenchHostController({ config: store });
  const key = 'fake-key-6ac9';
  const config = {
    provider: 'openai_compatible',
    model: 'model-a',
    baseUrl: 'https://model.example/a',
  };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ error: { message: '厂商拒绝了 ' + key } }, { status: 401 }),
    )
    .mockResolvedValueOnce(Response.json({ data: [] }));
  vi.stubGlobal('fetch', fetch);
  try {
    await host.dispatch({ type: 'save_builtin_director', config: { ...config, apiKey: key } });
    expect(store.read().builtinDirector?.apiKey).toBe(key);
    expect(host.getSnapshot().builtinDirector).toEqual({
      ...config,
      apiKeyConfigured: true,
      supportsImages: false,
    });
    await expect(host.dispatch({ type: 'test_builtin_director', config })).rejects.toThrow(
      '401 厂商拒绝了 [已隐藏]',
    );
    expect(fetch).toHaveBeenCalledWith(
      config.baseUrl + '/models',
      expect.objectContaining({ headers: { Authorization: 'Bearer ' + key }, redirect: 'error' }),
    );
    for (const type of ['save_builtin_director', 'test_builtin_director']) {
      for (const changed of [
        { ...config, baseUrl: 'https://new.example/v1' },
        { ...config, baseUrl: 'https://model.example/b' },
        { provider: 'qwen', model: 'new-model' },
      ])
        await expect(host.dispatch({ type, config: changed })).rejects.toThrow('重新输入');
    }
    expect(fetch).toHaveBeenCalledTimes(1);
    const updated = { ...config, baseUrl: 'https://new.example/v1', apiKey: 'new-synthetic-key' };
    await host.dispatch({ type: 'test_builtin_director', config: updated });
    expect(fetch).toHaveBeenLastCalledWith(
      updated.baseUrl + '/models',
      expect.objectContaining({ headers: { Authorization: 'Bearer ' + updated.apiKey } }),
    );
    expect(store.read().builtinDirector?.baseUrl).toBe(config.baseUrl);
    await host.dispatch({ type: 'save_builtin_director', config: { ...config, model: 'model-b' } });
    expect(store.read().builtinDirector?.apiKey).toBe(key);
    expect(JSON.stringify(host.getSnapshot())).not.toContain(key);
  } finally {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('无本机通道时只给从未选择的用户默认内置导演，明确选择自动或旧通道均保留', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lt-builtin-default-'));
  const store = new AppConfigStore(root);
  const codex = AGENT_PRESETS[0];
  if (!codex) throw new Error('缺少本机通道预设');
  let host = new WorkbenchHostController({ config: store, detectAgents: async () => [codex] });
  try {
    await vi.waitFor(() => expect(host.getSnapshot().detectedAgents).toContainEqual(codex));
    expect(host.getSnapshot().preferredAgent).toBeNull();
    await host.close();
    host = new WorkbenchHostController({ config: store, detectAgents: async () => [] });
    await vi.waitFor(() => expect(host.getSnapshot().preferredAgent).toEqual(BUILTIN_DIRECTOR));
    await host.dispatch({ type: 'set_preferred_agent', preferredAgent: null });
    await host.close();
    host = new WorkbenchHostController({ config: store, detectAgents: async () => [] });
    await new Promise((resolve) => setImmediate(resolve));
    expect(host.getSnapshot().preferredAgent).toBeNull();
    await host.close();
    const previous = store.read();
    delete previous.agentSelectionExplicit;
    store.write({ ...previous, preferredAgent: codex });
    host = new WorkbenchHostController({ config: store, detectAgents: async () => [] });
    await new Promise((resolve) => setImmediate(resolve));
    expect(host.getSnapshot().preferredAgent).toEqual(codex);
  } finally {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([
  { provider: 'retired', model: 'test-vision' },
  { provider: 'anthropic', model: 'retired' },
])(
  '已下架配置 $provider/$model 保留其他偏好，明确拒绝连接和保存，允许改用有效模型',
  async (stale) => {
    const root = mkdtempSync(join(tmpdir(), 'lt-retired-'));
    const catalogPath = createBundle(root);
    writeFileSync(catalogPath, JSON.stringify(catalog));
    const config = new AppConfigStore(join(root, 'config'));
    config.write({
      ...config.read(),
      preferredAgent: BUILTIN_DIRECTOR,
      uiTheme: 'light',
      builtinDisclosureAccepted: true,
      builtinDirector: { ...stale, apiKey: 'obsolete-demo-key' },
    });
    const host = new WorkbenchHostController({
      config,
      agentResolution: { bundledAdaptersDir: join(root, 'acp-adapters') },
    });
    try {
      const snapshot = host.getSnapshot();
      expect(snapshot.uiTheme).toBe('light');
      expect(snapshot.builtinDirector).toBeUndefined();
      expect(snapshot.agentAvailability).toContainEqual(
        expect.objectContaining({ id: 'builtin', status: 'missing_key' }),
      );
      expect(JSON.stringify(host.readBuiltinProviderCatalog())).not.toContain('keyEnv');
      for (const type of ['save_builtin_director', 'test_builtin_director']) {
        await expect(host.dispatch({ type, config: stale })).rejects.toThrow('重新选择');
      }
      await host.dispatch({
        type: 'create_work',
        directory: join(root, 'work'),
        title: '合成作品',
      });
      await expect(host.dispatch({ type: 'send_prompt', text: '测试连接' })).rejects.toThrow(
        '重新选择',
      );
      const valid = { provider: 'anthropic', model: 'test-vision', apiKey: 'new-demo-key' };
      await host.dispatch({ type: 'save_builtin_director', config: valid });
      expect(host.getSnapshot().builtinDirector).toMatchObject({
        provider: valid.provider,
        model: valid.model,
        supportsImages: true,
        apiKeyConfigured: true,
      });
    } finally {
      await host.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it('内置子进程仅透传已设置的代理、CA 和系统变量，认证只用当前厂商首选 Key', () => {
  const root = mkdtempSync(join(tmpdir(), 'lt-private-env-'));
  try {
    const network = [
      'HTTP_PROXY',
      'HTTPS_PROXY',
      'NO_PROXY',
      'ALL_PROXY',
      'http_proxy',
      'https_proxy',
      'no_proxy',
      'all_proxy',
      'SSL_CERT_DIR',
      'SSL_CERT_FILE',
      'NODE_EXTRA_CA_CERTS',
    ];
    for (const name of network) vi.stubEnv(name, 'synthetic-network');
    for (const name of [
      'OPENAI_API_KEY',
      'DEEPSEEK_API_KEY',
      'ANTHROPIC_AUTH_TOKEN',
      'ANTHROPIC_OAUTH_TOKEN',
      'ANTHROPIC_API_KEY',
      'NODE_OPTIONS',
      'PI_OFFLINE',
      'HOME',
      'USERPROFILE',
      'PATH',
      'UNRELATED',
    ]) {
      vi.stubEnv(name, 'foreign');
    }
    const inherited = builtinSystemEnvironment();
    for (const name of network) expect(inherited[name]).toBe('synthetic-network');
    vi.stubEnv('ALL_PROXY', undefined);
    expect(builtinSystemEnvironment()).not.toHaveProperty('ALL_PROXY');
    expect(Object.values(inherited)).not.toContain('foreign');
    const custom = {
      provider: 'openai_compatible',
      model: 'demo',
      baseUrl: 'https://example.test',
      apiKey: 'private-key',
    };
    const modelFile = join(root, 'models.json');
    for (const value of [undefined, false, true]) {
      prepareBuiltinProfile(
        root,
        { ...custom, ...(value !== undefined && { supportsImages: value }) },
        catalog,
        '合成导演测试提示',
      );
      const models = JSON.parse(readFileSync(modelFile, 'utf8')).providers[
        'linetest-openai_compatible'
      ].models;
      expect(models[0].input).toEqual(value ? ['text', 'image'] : ['text']);
    }
    const env = {
      ...inherited,
      ...prepareBuiltinProfile(
        root,
        { provider: 'anthropic', model: 'test-vision', apiKey: 'demo-key' },
        catalog,
        '合成导演测试提示',
      ),
    };
    expect(Object.keys(env).filter((k) => /_KEY$|_TOKEN$/.test(k))).toEqual(['ANTHROPIC_API_KEY']);
    expect(env.ANTHROPIC_API_KEY).toBe('demo-key');
    expect(env.PI_OFFLINE).toBe('1');
    expect(existsSync(modelFile)).toBe(false);
    expect(JSON.parse(readFileSync(join(root, 'settings.json'), 'utf8'))).toMatchObject({
      defaultProvider: 'anthropic',
      defaultModel: 'test-vision',
      enabledModels: ['anthropic/test-vision'],
    });
    const multiModelCatalog = {
      ...catalog,
      providers: [
        ...catalog.providers,
        {
          id: 'deepseek',
          name: 'DeepSeek',
          group: 'domestic' as const,
          keyEnv: 'DEEPSEEK_API_KEY',
          models: [
            {
              id: 'deepseek-flash',
              name: 'DeepSeek V4.1 Flash',
              supportsImages: true,
              contextWindow: 1_000_000,
              reasoning: true,
            },
            {
              id: 'deepseek-v4-pro',
              name: 'DeepSeek V4 Pro',
              supportsImages: false,
              contextWindow: 1_000_000,
              reasoning: true,
            },
          ],
        },
      ],
    };
    prepareBuiltinProfile(
      root,
      { provider: 'deepseek', model: 'deepseek-v4-pro', apiKey: 'demo-key' },
      multiModelCatalog,
      '合成导演测试提示',
    );
    expect(JSON.parse(readFileSync(join(root, 'settings.json'), 'utf8'))).toMatchObject({
      defaultProvider: 'deepseek',
      defaultModel: 'deepseek-v4-pro',
      enabledModels: ['deepseek/deepseek-flash', 'deepseek/deepseek-v4-pro'],
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
