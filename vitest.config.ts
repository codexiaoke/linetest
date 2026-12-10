import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { conditions: ['development', 'node', 'import'] },
  test: {
    environment: 'node',
    // 兜底隔离：未显式 stubEnv 的测试默认把应用偏好重定位到临时目录，
    // 防止任何代码路径（如 AppConfigStore 默认构造）读写用户真实 ~/.linetest/config.json。
    env: { LINETEST_CONFIG_DIR: join(tmpdir(), `linetest-vitest-config-${process.pid}`) },
    include: [
      'scripts/**/*.test.ts',
      'packages/*/tests/**/*.test.ts',
      'apps/desktop/**/*.test.{ts,tsx}',
    ],
  },
});
