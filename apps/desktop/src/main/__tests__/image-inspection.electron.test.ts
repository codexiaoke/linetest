import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'vite';
import { it } from 'vitest';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;

it.skipIf(!electron)(
  '真实离屏页查看透明截图、抽检图片片段并试跑 Canvas 图片提案',
  async () => {
    if (!electron) return;
    const root = mkdtempSync(join(tmpdir(), 'lt-image-inspection-'));
    try {
      // 测试入口复用桌面构建的预加载桥和离屏页，主进程只启动临时作品的工具链。
      for (const folder of ['preload', 'renderer']) {
        symlinkSync(
          fileURLToPath(new URL('../../../out/' + folder, import.meta.url)),
          join(root, folder),
          'junction',
        );
      }
      const conditions = ['development', 'node', 'import'];
      await build({
        configFile: false,
        logLevel: 'error',
        resolve: { conditions, mainFields: ['main'] },
        build: {
          ssr: fileURLToPath(new URL('./image-inspection-runner.ts', import.meta.url)),
          outDir: join(root, 'main'),
          rolldownOptions: { output: { entryFileNames: 'run.mjs' } },
        },
        ssr: {
          external: ['electron'],
          noExternal: true,
          resolve: { conditions, mainFields: ['main'] },
        },
      });
      const env: NodeJS.ProcessEnv = { ...process.env, HOME: root, LINETEST_CONFIG_DIR: root };
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.ELECTRON_RENDERER_URL;
      await promisify(execFile)(electron, [join(root, 'main', 'run.mjs')], {
        cwd: root,
        env,
        timeout: 25_000,
        killSignal: 'SIGKILL',
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  30_000,
);
