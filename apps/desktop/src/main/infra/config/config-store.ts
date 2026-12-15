import { mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AppConfigSchema, type AppConfig, type UiTheme } from '@linetest/contracts';
import { writeFileAtomic } from '../atomic-fs.js';
import { migrateLegacyMcpSpeechConfig } from './speech-config-migration.js';

/** 读取全局配置并执行旧字段自动迁移后的结果，写盘或数据异常时保留原配置并返回可见提示。 */
export interface ConfigReadResult {
  readonly config: AppConfig;
  readonly migrated: boolean;
  readonly warning?: string;
}

const WRITE_MIGRATION_WARNING =
  '检测到旧版「本地 MCP 语音」配置，但写回新配置文件失败，原配置已保留。请检查配置目录权限，或前往「设置 → 配音」手动添加「本地克隆语音 (MCP)」。';

/** 全局凭据只保存在本机，只有文件缺失可以回退默认值，损坏配置必须显式报错。 */
export class AppConfigStore {
  constructor(
    readonly configDir = process.env.LINETEST_CONFIG_DIR?.trim() || join(homedir(), '.linetest'),
  ) {}
  get path() {
    return join(this.configDir, 'config.json');
  }

  /**
   * 读取本机 `config.json` 并按需幂等迁移旧 `plugins.mcp_speech` 到 `speechProfiles`。
   * 仅当实际完成迁移或清理时才经临时文件 + 原子 `rename` 写回；写回失败或旧数据异常时保留原字段，不丢失用户数据。
   */
  readWithMigration(): ConfigReadResult {
    let json: string;
    try {
      json = readFileSync(this.path, 'utf8');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return { config: AppConfigSchema.parse({}), migrated: false };
      }
      throw error;
    }
    const parsed = AppConfigSchema.parse(JSON.parse(json));
    const migration = migrateLegacyMcpSpeechConfig(parsed);
    if (migration.status === 'noop') {
      return { config: parsed, migrated: false };
    }
    if (migration.status === 'failed') {
      return { config: parsed, migrated: false, warning: migration.warning };
    }
    try {
      this.write(migration.config);
      return {
        config: migration.config,
        migrated: migration.status === 'migrated',
      };
    } catch {
      return { config: parsed, migrated: false, warning: WRITE_MIGRATION_WARNING };
    }
  }

  read(): AppConfig {
    return this.readWithMigration().config;
  }

  write(value: AppConfig): void {
    const config = AppConfigSchema.parse(value);
    mkdirSync(this.configDir, { recursive: true, mode: 0o700 });
    writeFileAtomic(this.path, JSON.stringify(config, null, 2), { mode: 0o600 });
  }

  resolveTheme(theme: UiTheme, systemTheme: () => 'dark' | 'light') {
    return theme === 'system' ? systemTheme() : theme;
  }
}
