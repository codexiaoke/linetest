import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppConfigSchema, type SpeechProfile } from '@linetest/contracts';
import { AppConfigStore } from '../config/config-store.js';
import {
  LEGACY_MCP_SPEECH_PLUGIN_ID,
  migrateLegacyMcpSpeechConfig,
} from '../config/speech-config-migration.js';
import {
  redactSecretText,
  summarizeSpeechProfile,
  summarizeSpeechProfileForAcp,
} from '../../domains/speech/tts/speech-gateway.js';
import { OPENAI_SPEECH_PLUGIN_ID } from '../../domains/plugins/plugin-host.js';
import { WorkbenchHostController } from '../../workbench/workbench-controller.js';
import {
  applyFixture,
  acceptEdit,
  tone,
  voiceClip,
} from '../../__tests__/fixtures/media-fixtures.js';

const roots: string[] = [];

function tempDir() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-speech-migrate-')));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function writeRawConfig(configDir: string, raw: Record<string, unknown>) {
  mkdirSync(configDir, { recursive: true });
  const filePath = join(configDir, 'config.json');
  writeFileSync(filePath, JSON.stringify(raw, null, 2), 'utf8');
  return filePath;
}

describe('旧版 plugins.mcp_speech 自动迁移与配音入口统一', () => {
  it('有旧无新：保留全部字段，生效旧配置自动设为默认档并原子写回且移除旧字段', () => {
    const root = tempDir();
    const cfgDir = join(root, 'cfg');
    vi.stubEnv('LINETEST_CONFIG_DIR', cfgDir);
    const cfgPath = writeRawConfig(cfgDir, {
      plugins: {
        mcp_speech: {
          enabled: true,
          settings: {
            command: '/opt/venv/bin/python',
            args: '/opt/tts/server.py --device mps',
            toolName: 'clone_voice',
            processing: 'studio',
            language: 'Chinese',
            seed: '77',
            voice: 'narrator-zh',
            customOption: 'keep-me',
          },
        },
        [OPENAI_SPEECH_PLUGIN_ID]: {
          enabled: false,
          settings: { asrModel: 'whisper-1' },
        },
      },
    });

    const store = new AppConfigStore();
    expect(store.path).toBe(cfgPath);
    const first = store.readWithMigration();
    expect(first.migrated).toBe(true);
    expect(first.warning).toBeUndefined();
    expect(first.config.plugins[LEGACY_MCP_SPEECH_PLUGIN_ID]).toBeUndefined();
    expect(first.config.plugins[OPENAI_SPEECH_PLUGIN_ID]).toEqual({
      enabled: false,
      settings: { asrModel: 'whisper-1' },
    });
    expect(first.config.speechProfiles).toHaveLength(1);
    const migrated = first.config.speechProfiles[0];
    expect(migrated).toEqual({
      id: 'migrated-mcp-speech',
      name: '本地克隆语音 (MCP)',
      driver: 'mcp_speech',
      enabled: true,
      voice: 'narrator-zh',
      language: 'Chinese',
      extra: {
        command: '/opt/venv/bin/python',
        args: '/opt/tts/server.py --device mps',
        toolName: 'clone_voice',
        processing: 'studio',
        seed: 77,
        customOption: 'keep-me',
      },
    });
    expect(first.config.activeSpeechProfileId).toBe(migrated?.id);

    // 校验原子写回：权限 0600、目录无残留临时文件、磁盘已移除旧字段。
    if (process.platform !== 'win32') {
      expect(statSync(cfgPath).mode & 0o777).toBe(0o600);
    }
    expect(readdirSync(cfgDir)).toEqual(['config.json']);
    const persisted = JSON.parse(readFileSync(cfgPath, 'utf8')) as Record<string, unknown>;
    expect(persisted.plugins).not.toHaveProperty('mcp_speech');
    expect(persisted.activeSpeechProfileId).toBe('migrated-mcp-speech');

    // 重复启动幂等：再次读取不重复生成配置档，也不重复写盘。
    const writeSpy = vi.spyOn(store, 'write');
    const second = store.readWithMigration();
    expect(second.migrated).toBe(false);
    expect(second.warning).toBeUndefined();
    expect(second.config.speechProfiles).toHaveLength(1);
    expect(writeSpy).not.toHaveBeenCalled();
  });
});

describe('迁移时保留已有默认档', () => {
  it('旧配置停用或已有已启用默认档时，不覆盖 activeSpeechProfileId', () => {
    const disabledOld = AppConfigSchema.parse({
      plugins: {
        mcp_speech: {
          enabled: false,
          settings: { command: '/usr/bin/python3', args: 'tts.py' },
        },
      },
    });
    const disabledRes = migrateLegacyMcpSpeechConfig(disabledOld);
    expect(disabledRes.status).toBe('migrated');
    if (disabledRes.status !== 'migrated') throw new Error('预期迁移成功');
    expect(disabledRes.config.speechProfiles[0]?.enabled).toBe(false);
    expect(disabledRes.config.activeSpeechProfileId).toBeNull();

    const activeCloud: SpeechProfile = {
      id: 'cloud-default',
      name: '云端默认',
      driver: 'openai_compat',
      enabled: true,
      apiKey: 'synthetic-cloud-key',
    };
    const withExistingActive = AppConfigSchema.parse({
      speechProfiles: [activeCloud],
      activeSpeechProfileId: activeCloud.id,
      plugins: {
        mcp_speech: {
          enabled: true,
          settings: { command: '/usr/bin/python3', args: 'tts.py' },
        },
      },
    });
    const keepDefaultRes = migrateLegacyMcpSpeechConfig(withExistingActive);
    expect(keepDefaultRes.status).toBe('migrated');
    if (keepDefaultRes.status !== 'migrated') throw new Error('预期迁移成功');
    expect(keepDefaultRes.config.speechProfiles).toHaveLength(2);
    expect(keepDefaultRes.config.activeSpeechProfileId).toBe(activeCloud.id);
  });
});

describe('迁移时复用等价配置档', () => {
  it('两者都有：已存在等价 mcp_speech 配置档时不重复生成，并在旧配置原为生效源时设为默认档', () => {
    const existing: SpeechProfile = {
      id: 'my-local-mcp',
      name: '自定义命名 MCP',
      driver: 'mcp_speech',
      enabled: true,
      voice: 'v1',
      language: 'Chinese',
      extra: {
        command: '/opt/bin/python',
        args: ['server.py', '--port', '9000'],
        toolName: 'generate_voiceover',
        processing: 'clarity',
        seed: 7,
      },
    };
    const both = AppConfigSchema.parse({
      speechProfiles: [existing],
      activeSpeechProfileId: null,
      plugins: {
        mcp_speech: {
          enabled: true,
          settings: {
            command: '/opt/bin/python',
            args: 'server.py --port 9000',
            toolName: 'generate_voiceover',
            processing: 'clarity',
            language: 'Chinese',
            voice: 'v1',
            seed: '7',
          },
        },
      },
    });
    const result = migrateLegacyMcpSpeechConfig(both);
    expect(result.status).toBe('migrated');
    if (result.status !== 'migrated') throw new Error('预期复用已有配置档');
    expect(result.reusedExisting).toBe(true);
    expect(result.profileId).toBe('my-local-mcp');
    expect(result.config.speechProfiles).toEqual([existing]);
    expect(result.config.activeSpeechProfileId).toBe('my-local-mcp');
    expect(result.config.plugins[LEGACY_MCP_SPEECH_PLUGIN_ID]).toBeUndefined();

    // 不等价的 mcp_speech 配置档则保留两者并生成不冲突 ID。
    const different = AppConfigSchema.parse({
      speechProfiles: [{ ...existing, id: 'migrated-mcp-speech' }],
      activeSpeechProfileId: 'migrated-mcp-speech',
      plugins: {
        mcp_speech: {
          enabled: true,
          settings: { command: '/other/python', args: 'other.py' },
        },
      },
    });
    const diffRes = migrateLegacyMcpSpeechConfig(different);
    expect(diffRes.status).toBe('migrated');
    if (diffRes.status !== 'migrated') throw new Error('预期新增不等价配置档');
    expect(diffRes.reusedExisting).toBe(false);
    expect(diffRes.profileId).toBe('migrated-mcp-speech-2');
    expect(diffRes.config.speechProfiles).toHaveLength(2);
    expect(diffRes.config.activeSpeechProfileId).toBe('migrated-mcp-speech');
  });
});

describe('旧配置清理与异常恢复', () => {
  it('已停用的空占位 plugins.mcp_speech 静默清理，不创建空配置档且不触发告警', () => {
    const root = tempDir();
    const cfgDir = join(root, 'cfg');
    writeRawConfig(cfgDir, {
      plugins: { mcp_speech: { enabled: false, settings: {} } },
    });
    const store = new AppConfigStore(cfgDir);
    const res = store.readWithMigration();
    expect(res.migrated).toBe(false);
    expect(res.warning).toBeUndefined();
    expect(res.config.speechProfiles).toEqual([]);
    expect(res.config.plugins).not.toHaveProperty('mcp_speech');
  });

  it.each([
    ['缺少启动命令', { enabled: true, settings: { args: 'server.py --api-key=secret-123' } }],
    ['command 非字符串', { enabled: true, settings: { command: 12345 } }],
    ['args 非法类型', { enabled: true, settings: { command: 'python', args: { bad: true } } }],
    ['seed 非整数', { enabled: true, settings: { command: 'python', seed: 'not-int' } }],
    ['voice 非字符串', { enabled: true, settings: { command: 'python', voice: ['bad'] } }],
  ] as const)(
    '坏数据保留原样（%s）：不丢原字段、不写坏配置档并给出不含凭据的可见提示',
    async (_label, legacyEntry) => {
      const root = tempDir();
      const cfgDir = join(root, 'cfg');
      const cfgPath = writeRawConfig(cfgDir, {
        plugins: { mcp_speech: legacyEntry },
      });
      const beforeText = readFileSync(cfgPath, 'utf8');
      const store = new AppConfigStore(cfgDir);
      const res = store.readWithMigration();
      expect(res.migrated).toBe(false);
      expect(res.warning).toContain('未能自动迁移');
      expect(res.warning).not.toContain('secret-123');
      expect(res.config.speechProfiles).toEqual([]);
      expect(res.config.plugins.mcp_speech).toEqual(legacyEntry);
      expect(readFileSync(cfgPath, 'utf8')).toBe(beforeText);

      // 宿主快照可见迁移告警，且绝不泄露参数中的凭据。
      const host = new WorkbenchHostController({ config: store });
      try {
        const snapshot = host.getSnapshot();
        expect(snapshot.speechMigrationWarning).toContain('未能自动迁移');
        expect(JSON.stringify(snapshot)).not.toContain('secret-123');
      } finally {
        await host.close();
      }
    },
  );

  it('迁移写回失败时保留原配置字段并给出可见提示', () => {
    const root = tempDir();
    const cfgDir = join(root, 'cfg');
    const legacy = {
      enabled: true,
      settings: { command: '/usr/bin/python3', args: 'server.py' },
    };
    const cfgPath = writeRawConfig(cfgDir, { plugins: { mcp_speech: legacy } });
    const beforeText = readFileSync(cfgPath, 'utf8');
    const store = new AppConfigStore(cfgDir);
    vi.spyOn(store, 'write').mockImplementation(() => {
      throw new Error('EACCES: read-only');
    });

    const res = store.readWithMigration();
    expect(res.migrated).toBe(false);
    expect(res.warning).toContain('写回新配置文件失败');
    expect(res.config.plugins.mcp_speech).toEqual(legacy);
    expect(res.config.speechProfiles).toEqual([]);
    expect(readFileSync(cfgPath, 'utf8')).toBe(beforeText);
  });
});

describe('迁移后的凭据隔离', () => {
  it('凭据隔离与命令变更绑定不回退：MCP 参数凭据全链路脱敏且更换命令禁止沿用旧凭据', async () => {
    const root = tempDir();
    const cfgDir = join(root, 'cfg');
    const secret = 'mcp-secret-token-value';
    writeRawConfig(cfgDir, {
      plugins: {
        mcp_speech: {
          enabled: true,
          settings: {
            command: '/trusted/python',
            args: `server.py --api-key="${secret}"`,
            toolName: 'tts',
            voice: 'clone-1',
          },
        },
      },
    });
    const store = new AppConfigStore(cfgDir);
    const host = new WorkbenchHostController({ config: store });
    try {
      const snapshot = host.getSnapshot();
      expect(JSON.stringify(snapshot)).not.toContain(secret);
      expect(snapshot.speechProfiles[0]).toMatchObject({
        id: 'migrated-mcp-speech',
        driver: 'mcp_speech',
        configured: true,
        hasSecret: true,
        supportsTimestamps: true,
      });

      const storedProfile = store.read().speechProfiles[0];
      if (!storedProfile) throw new Error('缺少已迁移配置档');
      expect(redactSecretText(`failed with ${secret}`, storedProfile)).toBe('failed with [已隐藏]');
      expect(
        JSON.stringify(summarizeSpeechProfile({ ...storedProfile, name: `含凭据 ${secret}` })),
      ).not.toContain(secret);
      expect(
        JSON.stringify(
          summarizeSpeechProfileForAcp({ ...storedProfile, voice: secret }, [storedProfile]),
        ),
      ).not.toContain(secret);

      // 更换启动命令但未重填参数时，拒绝沿用旧含凭据 args。
      await expect(
        host.dispatch({
          type: 'save_speech_profile',
          preserveSecret: true,
          profile: {
            id: storedProfile.id,
            name: storedProfile.name,
            driver: 'mcp_speech',
            enabled: true,
            extra: { command: '/untrusted/other-bin' },
          },
        }),
      ).rejects.toThrow('重新填写含凭据的参数');
    } finally {
      await host.close();
    }
  });
});

describe('迁移后的配音接线', () => {
  it('自动迁移后的 mcp_speech 配置档直接驱动配音与试听只读桥，重复启动不产生重复档', async () => {
    const root = tempDir();
    const cfgDir = join(root, 'cfg');
    const workDir = join(root, 'work');
    const wavBytes = tone();
    writeRawConfig(cfgDir, {
      plugins: {
        mcp_speech: {
          enabled: true,
          settings: {
            command: '/opt/python',
            args: 'server.py --model qwen',
            toolName: 'generate_voiceover',
            processing: 'clarity',
            language: 'Chinese',
            voice: 'my-voice',
            seed: '9',
          },
        },
      },
    });

    const mcpSynthesizer = vi.fn(async () => ({ wav: wavBytes }));
    const config = new AppConfigStore(cfgDir);
    const host1 = new WorkbenchHostController({
      config,
      speechGateway: { mcpSynthesizer },
    });
    try {
      const snap = host1.getSnapshot();
      expect(snap.activeSpeechProfileId).toBe('migrated-mcp-speech');
      expect(snap.plugins.find((p) => p.id === LEGACY_MCP_SPEECH_PLUGIN_ID)).toBeUndefined();

      // 试听只读桥可直接试听迁移后的配置档，且不改写磁盘 config.json。
      const beforePreview = readFileSync(config.path, 'utf8');
      const preview = await host1.previewSpeechProfile('migrated-mcp-speech', '试听一句');
      expect(preview).toMatchObject({ mimeType: 'audio/wav' });
      expect(readFileSync(config.path, 'utf8')).toBe(beforePreview);
      expect(mcpSynthesizer).toHaveBeenCalledWith(
        '试听一句',
        {
          command: '/opt/python',
          args: ['server.py', '--model', 'qwen'],
          toolName: 'generate_voiceover',
          voice: 'my-voice',
          processing: 'clarity',
          language: 'Chinese',
          seed: 9,
        },
        expect.any(AbortSignal),
      );

      // 作品内 导演配音 只走配置档。
      await host1.dispatch({ type: 'create_work', title: '迁移配音测试', directory: workDir });
      applyFixture(host1, {
        type: 'add_clip',
        trackId: 'voice',
        clip: voiceClip('v1', '迁移测试。'),
      });
      await acceptEdit(host1, 'speak_narration', { synthesize: true, clipIds: ['v1'] });
      expect(mcpSynthesizer).toHaveBeenCalledTimes(2);
    } finally {
      await host1.close();
    }

    // 模拟二次启动，确认幂等且配置档不重复。
    const host2 = new WorkbenchHostController({ config: new AppConfigStore(cfgDir) });
    try {
      expect(host2.getSnapshot().speechProfiles).toHaveLength(1);
      expect(host2.getSnapshot().activeSpeechProfileId).toBe('migrated-mcp-speech');
      expect(host2.getSnapshot().speechMigrationWarning).toBeUndefined();
    } finally {
      await host2.close();
    }
  });
});
