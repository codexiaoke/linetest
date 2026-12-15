import { execFile } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { desktopPackageRoot } from '../../../infra/app-paths.js';

const versionSchema = z.object({
  protocol: z.literal('linetest-speech-worker/1'),
  gplFree: z.literal(true),
  version: z
    .string()
    .trim()
    .regex(/^\d+(?:\.\d+)*(?:[-+][\w.-]+)?$/),
});

/** 显式传入宿主目录时仅查该目录，避免打包态回退到环境变量或外部路径。 */
export function resolveSpeechRuntimeBinary(overrideDir?: string): string | undefined {
  const binary =
    process.platform === 'win32' ? 'linetest-speech-worker.exe' : 'linetest-speech-worker';
  const resources = process.resourcesPath;
  const directories = overrideDir
    ? [overrideDir]
    : [
        process.env.LINETEST_SPEECH_RUNTIME_DIR,
        resources && join(resources, 'speech-runtime'),
        join(
          desktopPackageRoot(),
          'vendor',
          'speech-runtime',
          process.platform + '-' + process.arch,
        ),
      ];
  for (const directory of directories) {
    if (!directory) continue;
    try {
      const path = resolve(directory, binary);
      if (lstatSync(path).isFile()) return path;
    } catch {
      // 开发态或未安装的平台目录可以不存在。
    }
  }
  return undefined;
}

/** 只向主进程返回可验证的版本和路径，外部进程的输出、错误均不可透传。 */
export async function probeSpeechRuntime(overrideDir?: string, signal?: AbortSignal) {
  try {
    const binaryPath = resolveSpeechRuntimeBinary(overrideDir);
    if (binaryPath) {
      const { stdout } = await promisify(execFile)(binaryPath, ['--version'], {
        signal,
        timeout: 5000,
        killSignal: 'SIGKILL',
        maxBuffer: 8192,
        windowsHide: true,
      });
      const { version } = versionSchema.parse(JSON.parse(stdout));
      return { available: true, binaryPath, version } as const;
    }
  } catch {
    // 探测失败仍允许浏览、迁移及管理模型。
  }
  return { available: false } as const;
}
