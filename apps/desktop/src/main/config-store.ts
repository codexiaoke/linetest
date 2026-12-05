import { mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AppConfigSchema, type AppConfig, type UiTheme } from '@linetest/contracts';
import { writeFileAtomic } from './atomic-fs.js';

/** 全局凭据只保存在本机，只有文件缺失可以回退默认值，损坏配置必须显式报错。 */
export class AppConfigStore {
  constructor(
    readonly configDir = process.env.LINETEST_CONFIG_DIR?.trim() || join(homedir(), '.linetest'),
  ) {}
  get path() {
    return join(this.configDir, 'config.json');
  }
  read(): AppConfig {
    let json: string;
    try {
      json = readFileSync(this.path, 'utf8');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        return AppConfigSchema.parse({});
      throw error;
    }
    return AppConfigSchema.parse(JSON.parse(json));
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
