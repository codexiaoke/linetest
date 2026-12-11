import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { BUILTIN_DIRECTOR, AGENT_PRESETS } from '@linetest/contracts';
import { WorkbenchHostController } from '../workbench-controller.js';
import { AppConfigStore } from '../config-store.js';
import { builtinAvailability, builtinFiles } from '../builtin-director.js';

afterEach(() => vi.unstubAllGlobals());

it('随包适配器、Pi 和落盘脱敏扩展齐全后按是否配置 Key 诊断', () => {
  const root = mkdtempSync(join(tmpdir(), 'lt-builtin-files-'));
  const adapters = join(root, 'acp-adapters');
  const config = { provider: 'kimi' as const, model: 'kimi-k3', apiKey: 'synthetic-key' };
  const cli = join(
    root,
    'builtin-agent/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js',
  );
  try {
    expect(builtinAvailability(config, Boolean(builtinFiles(adapters))).status).toBe(
      'missing_bundle',
    );
    mkdirSync(adapters);
    writeFileSync(join(adapters, 'pi-acp.mjs'), '');
    mkdirSync(dirname(cli), { recursive: true });
    writeFileSync(cli, '');
    expect(builtinAvailability(config, Boolean(builtinFiles(adapters))).status).toBe(
      'missing_bundle',
    );
    writeFileSync(join(root, 'builtin-agent/protect-history.ts'), '');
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
    expect(host.getSnapshot().builtinDirector).toEqual({ ...config, apiKeyConfigured: true });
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
