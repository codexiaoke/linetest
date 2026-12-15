import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { AppConfigSchema } from '@linetest/contracts';
import { AppConfigStore } from '../config/config-store.js';
import { migrateRawLegacySystemSayConfig } from '../config/system-say-migration.js';
import { WorkbenchHostController } from '../../workbench/workbench-controller.js';

const legacy = { id: 'old', name: '旧朗读', driver: 'system_say', enabled: true };
const cloud = { id: 'cloud', name: '配音', driver: 'openai_compat', apiKey: 'private-key' };
const disabled = { ...cloud, id: 'disabled', enabled: false };
const warning = '已移除旧版「系统免费朗读」配置，请在「设置 → 配音」配置真实配音服务。';

function storeWith(raw: unknown) {
  const directory = mkdtempSync(join(tmpdir(), 'linetest-retired-speech-'));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const store = new AppConfigStore(directory);
  writeFileSync(store.path, JSON.stringify(raw));
  return store;
}

it('仅含退役配置时可升级，原子写回一次且后续读取不再提示', () => {
  const store = storeWith({ speechProfiles: [legacy], activeSpeechProfileId: legacy.id });
  const write = vi.spyOn(store, 'write');
  const first = store.readWithMigration();
  expect(first).toMatchObject({
    migrated: true,
    warning,
    config: { speechProfiles: [], activeSpeechProfileId: null },
  });
  expect(AppConfigSchema.parse(JSON.parse(readFileSync(store.path, 'utf8')))).toEqual(first.config);
  expect(readdirSync(store.configDir)).toEqual(['config.json']);
  if (process.platform !== 'win32') expect(statSync(store.path).mode & 0o777).toBe(0o600);
  expect(store.readWithMigration()).toEqual({ migrated: false, config: first.config });
  expect(write).toHaveBeenCalledOnce();
});

it('移除所有旧档，默认选择跳过停用档并保留首个启用档的凭据和顺序', () => {
  const raw = {
    speechProfiles: [legacy, disabled, cloud, { ...legacy, id: 'old2' }, { ...cloud, id: 'last' }],
    activeSpeechProfileId: 'old2',
  };
  const store = storeWith(raw);
  const result = store.readWithMigration();
  expect(result.warning).toBe(warning);
  expect(result.config.speechProfiles).toEqual([
    disabled,
    { ...cloud, enabled: true },
    { ...cloud, id: 'last', enabled: true },
  ]);
  expect(result.config.activeSpeechProfileId).toBe(cloud.id);
  expect(store.read()).toEqual(result.config);
  expect(migrateRawLegacySystemSayConfig(result.config).status).toBe('noop');
  expect(migrateRawLegacySystemSayConfig(raw).status).toBe('migrated');
  expect(raw.speechProfiles).toHaveLength(5);
});

it.each(['last', null])('旧档非激活项时保留原默认选择 %s', (activeSpeechProfileId) => {
  const store = storeWith({
    speechProfiles: [cloud, legacy, { ...cloud, id: 'last' }],
    activeSpeechProfileId,
  });
  expect(store.readWithMigration()).toMatchObject({
    config: { activeSpeechProfileId, speechProfiles: [{ id: 'cloud' }, { id: 'last' }] },
    migrated: true,
    warning,
  });
});

it('无启用档时清空默认选择，并保留其他旧配置迁移失败提示', () => {
  const store = storeWith({
    speechProfiles: [legacy, disabled],
    activeSpeechProfileId: legacy.id,
    plugins: { mcp_speech: { enabled: true, settings: { command: 123 } } },
  });
  const result = store.readWithMigration();
  expect(result.config.activeSpeechProfileId).toBeNull();
  expect(result.warning).toContain(warning);
  expect(result.warning).toContain('未能自动迁移');
  expect(result.warning).not.toContain(cloud.apiKey);
  expect(store.read().plugins.mcp_speech?.settings.command).toBe(123);
});

it('写回失败保留磁盘原文，内存配置安全可用且不泄露异常，下次仍可重试', () => {
  const raw = {
    speechProfiles: [legacy, cloud],
    activeSpeechProfileId: legacy.id,
    plugins: { mcp_speech: { enabled: true, settings: { command: 'fixture' } } },
  };
  const store = storeWith(raw);
  vi.spyOn(store, 'write').mockImplementationOnce(() => {
    throw new Error(cloud.apiKey);
  });
  const result = store.readWithMigration();
  expect(result.migrated).toBe(false);
  expect(result.warning).toContain('写回新配置文件失败');
  expect(result.warning).not.toContain(cloud.apiKey);
  expect(result.config).toMatchObject({
    ...raw,
    speechProfiles: [cloud],
    activeSpeechProfileId: cloud.id,
  });
  expect(readFileSync(store.path, 'utf8')).toBe(JSON.stringify(raw));
  const retry = store.readWithMigration();
  expect(retry.migrated).toBe(true);
  expect(retry.config.plugins.mcp_speech).toBeUndefined();
  expect(retry.config.speechProfiles.map((p) => p.driver)).toEqual(['openai_compat', 'mcp_speech']);
});

it('非法结构与其他未知驱动仍报错，不覆盖原配置', () => {
  for (const raw of [
    null,
    [],
    { speechProfiles: 'invalid' },
    { speechProfiles: [legacy, null] },
    { speechProfiles: [{ ...legacy, id: 123 }] },
    { speechProfiles: [{ ...legacy, enabled: 'invalid' }] },
    { speechProfiles: [legacy, { ...cloud, driver: 'unknown' }] },
  ]) {
    const store = storeWith(raw);
    expect(() => store.read()).toThrow();
    expect(readFileSync(store.path, 'utf8')).toBe(JSON.stringify(raw));
  }
});

it('工作台首次加载旧配置时公开提示，原始凭据不进入快照', async () => {
  const config = storeWith({
    speechProfiles: [{ ...legacy, accessToken: 'retired-token' }, cloud],
    activeSpeechProfileId: legacy.id,
  });
  const host = new WorkbenchHostController({ config });
  try {
    const snapshot = host.getSnapshot();
    expect(snapshot.speechMigrationWarning).toBe(warning);
    expect(snapshot.activeSpeechProfileId).toBe(cloud.id);
    expect(snapshot.speechProfiles).toMatchObject([{ driver: cloud.driver, configured: true }]);
    expect(JSON.stringify(snapshot)).not.toMatch(/retired-token|private-key/);
  } finally {
    await host.close();
  }
});
