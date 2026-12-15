import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { agentCacheKey, BUILTIN_DIRECTOR } from '@linetest/contracts';
import { withMediaWork } from '../../__tests__/fixtures/media-fixtures.js';
import { AppConfigStore } from '../../infra/config/config-store.js';
import { WorkbenchHostController } from '../../workbench/workbench-controller.js';
import { directorWorkPort } from '../../workbench/director-work-port.js';
import { secret } from './director-worker-fixture.js';

const model = { id: 'alpha', supportsImages: true, reasoning: true, contextWindow: 32000 };
const provider = {
  id: 'one',
  name: '模型甲',
  provider: 'custom',
  baseUrl: 'https://example.invalid/v1',
  customModels: [model, { ...model, id: 'backup' }],
};
const first = { ...provider, apiKey: secret };
const second = {
  ...first,
  id: 'two',
  name: '模型乙',
  apiKey: 'sk-synthetic-2',
  customModels: [{ ...model, id: 'beta' }],
};
const request = { provider, preserveSecret: true };

it('多账号保存立即刷新当前导演、侧栏与路由，删除时回退默认与视觉模型', async () => {
  await withMediaWork(async (host) => {
    await host.dispatch({ type: 'set_preferred_agent', preferredAgent: BUILTIN_DIRECTOR });
    const before = host['current']?.acp;
    for (const account of [first, second])
      await host.dispatch({ type: 'save_builtin_provider', provider: account });
    expect(host['current']?.acp).not.toBe(before);
    const snapshot = host.getSnapshot();
    expect(snapshot.builtinProviders).toHaveLength(2);
    expect(snapshot.builtinProviders[0]).toMatchObject({ apiKeyConfigured: true });
    expect(snapshot.builtinProviders[0]).not.toHaveProperty('apiKey');
    expect(JSON.stringify(snapshot)).not.toContain('sk-synthetic');
    const configs = snapshot.agentConfigs[agentCacheKey(BUILTIN_DIRECTOR)];
    expect(configs).toEqual(snapshot.session.configOptions);
    expect(configs?.[0]?.options.map((o) => o.id)).toEqual(['one/alpha', 'one/backup', 'two/beta']);
    const ref = { providerId: 'one', modelId: 'alpha' };
    expect(snapshot.builtinRouting?.defaultModel).toEqual(ref);
    const routing = { defaultModel: { ...ref, thinkingLevel: 'high' }, visionModel: ref };
    for (const invalid of [
      { ...routing, sameProviderFallbackModelId: 'beta' },
      { defaultModel: { ...ref, modelId: 'beta' } },
    ])
      await expect(
        host.dispatch({ type: 'save_builtin_routing', routing: invalid }),
      ).rejects.toThrow();
    expect(host.getSnapshot().builtinRouting).toEqual(snapshot.builtinRouting);
    await host.dispatch({
      type: 'save_builtin_routing',
      routing: { ...routing, sameProviderFallbackModelId: 'backup' },
    });
    expect(host.getSnapshot().builtinRouting?.sameProviderFallbackModelId).toBe('backup');
    await host.dispatch({ type: 'delete_builtin_provider', providerId: 'one' });
    expect(host.getSnapshot().builtinRouting).toEqual({
      defaultModel: { providerId: 'two', modelId: 'beta' },
      visionModel: 'auto',
    });
    await host.dispatch({ type: 'delete_builtin_provider', providerId: 'two' });
    expect(host.getSnapshot().builtinDirector).toBeUndefined();
    expect(host.getSnapshot().session.configOptions).toEqual([]);
  });
});

it('拉取窄桥与普通派发都校验身份、模型和返回内容，探测仅复用同账号原地址的 Key', async () => {
  const probe = vi.fn().mockResolvedValue(undefined);
  const fetchModels = vi.fn().mockResolvedValue(['alpha', 'beta', 'alpha']);
  await withMediaWork(
    async (host) => {
      await host.dispatch({ type: 'save_builtin_provider', provider: first });
      await host.dispatch({ type: 'save_builtin_provider', ...request });
      await host.dispatch({ type: 'test_builtin_provider', ...request, modelId: 'backup' });
      expect(probe).toHaveBeenCalledWith(
        expect.objectContaining({ apiKey: secret, model: 'backup' }),
      );
      await expect(host.fetchBuiltinProviderModels(request)).resolves.toEqual(['alpha', 'beta']);
      await host.dispatch({ type: 'fetch_builtin_provider_models', ...request });
      expect(fetchModels).toHaveBeenCalledTimes(2);
      expect(fetchModels).toHaveBeenCalledWith(
        expect.objectContaining({ apiKey: secret, baseUrl: provider.baseUrl }),
      );
      for (const changed of [
        { id: 'other' },
        { baseUrl: provider.baseUrl + '/new' },
        { provider: 'deepseek' },
      ]) {
        const invalid = { ...request, provider: { ...provider, ...changed } };
        await expect(host.fetchBuiltinProviderModels(invalid)).rejects.toThrow('Key');
        await expect(host.dispatch({ type: 'test_builtin_provider', ...invalid })).rejects.toThrow(
          'Key',
        );
      }
      await expect(host.fetchBuiltinProviderModels({ ...request, extra: true })).rejects.toThrow(
        '无效',
      );
      await expect(host.fetchBuiltinProviderModels({ provider })).rejects.toThrow('Key');
      expect(fetchModels).toHaveBeenCalledTimes(2);
      for (const response of [[secret], [''], [{}]]) {
        fetchModels.mockResolvedValueOnce(response);
        await expect(host.fetchBuiltinProviderModels(request)).rejects.toThrow('模型列表无效');
      }
      probe.mockRejectedValueOnce(new Error('401 ' + secret));
      await expect(host.dispatch({ type: 'test_builtin_provider', ...request })).rejects.toThrow(
        '401 [已隐藏]',
      );
      await expect(
        host.dispatch({ type: 'save_builtin_provider', provider: { ...second, name: secret } }),
      ).rejects.toThrow('Key');
    },
    { probeBuiltinProvider: probe, fetchBuiltinModels: fetchModels },
  );
});

it.each(['直接删除', '更新后删除'])(
  '迁移后%s最后一个账号，重启不再复活旧字段和凭据',
  async (mode) => {
    const root = mkdtempSync(join(tmpdir(), 'lt-migrate-'));
    const config = new AppConfigStore(root);
    config.write({
      ...config.read(),
      builtinDirector: {
        provider: 'openai_compatible',
        baseUrl: provider.baseUrl,
        model: 'alpha',
        apiKey: secret,
      },
    });
    const host = new WorkbenchHostController({ config });
    try {
      const migrated = config.read().builtinProviders[0];
      if (!migrated) throw new Error('缺少已迁移账号');
      if (mode === '更新后删除') {
        await host.dispatch({ type: 'save_builtin_provider', provider: migrated });
        expect(config.read().builtinDirector).toBeUndefined();
      }
      await host.dispatch({ type: 'delete_builtin_provider', providerId: migrated.id });
      await host.close();
      const next = new WorkbenchHostController({ config: new AppConfigStore(root) });
      try {
        expect(next.getSnapshot().builtinProviders).toEqual([]);
        expect(config.read().builtinDirector).toBeUndefined();
        expect(JSON.stringify(config.read())).not.toContain(secret);
      } finally {
        await next.close();
      }
    } finally {
      await host.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it('同一联网服务逐次读取开关和启用的 DeepSeek 账号，跨作品复用限流器', async () => {
  const fetch = vi.fn(async () => Response.json({ results: [] }));
  await withMediaWork(
    async (host, _directory, root) => {
      const work = host['current'];
      if (!work) throw new Error('没有打开作品');
      const ctx = host['ctx'];
      const web = ctx.webResearch;
      const port = directorWorkPort(ctx, work);
      const search = () =>
        port.executeWebTool?.('web_search', { query: '示例' }, AbortSignal.timeout(5000));
      const toggle = (enabled: boolean) =>
        host.dispatch({ type: 'save_web_research_config', config: { enabled } });
      await toggle(false);
      expect(host.getSnapshot().webResearch.enabled).toBe(false);
      await expect(search()).rejects.toThrow('关闭');
      await toggle(true);
      await host.dispatch({ type: 'save_builtin_provider', provider: first });
      const save = (enabled: boolean) =>
        host.dispatch({
          type: 'save_builtin_provider',
          provider: { ...second, provider: 'deepseek', enabled },
        });
      await save(false);
      await expect(search()).rejects.toThrow('DeepSeek');
      expect(fetch).not.toHaveBeenCalled();
      await save(true);
      await expect(search()).resolves.toEqual({ provider: 'deepseek', results: [] });
      expect(fetch).toHaveBeenCalledWith(
        provider.baseUrl + '/tools/search',
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: 'Bearer ' + second.apiKey }),
        }),
      );
      await host.dispatch({
        type: 'create_work',
        directory: join(root, 'other'),
        title: '另一部作品',
      });
      expect(ctx.webResearch).toBe(web);
      expect(() => search()).toThrow('已关闭');
    },
    { webTransport: { fetch } },
  );
});
