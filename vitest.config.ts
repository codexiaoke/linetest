import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vitest/config';

const rootDir = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  resolve: {
    conditions: ['development', 'node', 'import'],
    alias: [
      {
        find: /^@linetest\/plugin-sdk$/,
        replacement: join(rootDir, 'packages/plugin-sdk/src/index.ts'),
      },
      {
        find: /^zod$/,
        replacement: join(rootDir, 'packages/plugin-sdk/node_modules/zod/index.js'),
      },
    ],
  },
  test: {
    environment: 'node',
    // 兜底隔离：未显式 stubEnv 的测试默认把应用偏好重定位到临时目录，
    // 防止任何代码路径（如 AppConfigStore 默认构造）读写用户真实 ~/.linetest/config.json。
    // 主进程集成测试会起真实子进程、SQLite 与文件 I/O，单例本机约 1.5–5 秒；
    // 默认 5 秒上限在多任务并发跑门禁时会偶发误判超时，统一放宽到 20 秒。
    testTimeout: 20_000,
    env: { LINETEST_CONFIG_DIR: join(tmpdir(), `linetest-vitest-config-${process.pid}`) },
    include: [
      'scripts/**/*.test.ts',
      'packages/*/tests/**/*.test.ts',
      'apps/desktop/**/*.test.{ts,tsx}',
      'docs/extending/examples/**/*.test.ts',
    ],
  },
});
