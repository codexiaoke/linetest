import { execFile } from 'node:child_process';
import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'vite';

/** 在独占临时目录构建并运行测试主进程，沿用桌面构建的预加载桥和离屏页。 */
export async function runElectronTest(
  electron: string,
  entry: URL,
  extraEnv: NodeJS.ProcessEnv = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'lt-electron-'));
  try {
    // 测试入口复用桌面构建的预加载桥和离屏页，主进程只启动临时作品的工具链。
    for (const folder of ['preload', 'renderer']) {
      symlinkSync(
        fileURLToPath(new URL('../../../../out/' + folder, import.meta.url)),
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
        ssr: fileURLToPath(entry),
        outDir: join(root, 'main'),
        rolldownOptions: { output: { entryFileNames: 'run.mjs' } },
      },
      ssr: {
        external: ['electron'],
        noExternal: true,
        resolve: { conditions, mainFields: ['main'] },
      },
    });
    // 离屏测试启动即隐藏 macOS 程序坞图标，避免并发测试在用户桌面弹出一排跳动图标或抢焦点。
    const bootEntry = join(root, 'main', 'boot.mjs');
    writeFileSync(
      bootEntry,
      "import { app } from 'electron';\napp.dock?.hide();\nawait import('./run.mjs');\n",
    );
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...extraEnv,
      HOME: root,
      LINETEST_CONFIG_DIR: root,
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    return await promisify(execFile)(electron, [bootEntry], {
      cwd: root,
      env,
      timeout: 50_000,
      killSignal: 'SIGKILL',
    });
  } finally {
    // Windows 上子进程退出后缓存目录的句柄可能延迟释放。异步退避后仍无法清理时必须让测试失败。
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  }
}
