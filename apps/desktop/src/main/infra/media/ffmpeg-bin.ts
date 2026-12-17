import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { basename, delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { shellPath } from 'shell-path';
import { desktopPackageRoot } from '../app-paths.js';
import { verifyFfmpegLicenseBanner } from './ffmpeg-license.js';

const run = promisify(execFile);

/** 经 LGPL 许可证校验的 FFmpeg / FFprobe 来源级别，便于诊断与排障归因。 */
export type FfmpegSource = 'configured' | 'env' | 'bundled' | 'path';

/** 经 LGPL 许可证校验的本机 FFmpeg / FFprobe 可执行路径、来源与运行环境。 */
export interface VerifiedFfmpeg {
  readonly command: string;
  readonly env: NodeJS.ProcessEnv;
  /** 命中来源：configured=设置指定，env=环境变量，bundled=随包附带，path=系统或登录 shell PATH。 */
  readonly source: FfmpegSource;
}

function isExistingFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function binaryFileName(binary: 'ffmpeg' | 'ffprobe'): string {
  return process.platform === 'win32' ? `${binary}.exe` : binary;
}

/**
 * 随包附带 FFmpeg 目录候选定位器：打包态优先取 `process.resourcesPath/ffmpeg`，
 * 开发态回退到 `apps/desktop/vendor/ffmpeg/<platform>-<arch>`。
 * 暴露为可替换方法对象以便单元测试在临时目录中隔离本机 vendor 产物。
 */
export const bundledFfmpegLookup = {
  resolveDirs(): string[] {
    const dirs: string[] = [];
    if (
      'resourcesPath' in process &&
      typeof process.resourcesPath === 'string' &&
      process.resourcesPath.length > 0
    ) {
      dirs.push(join(process.resourcesPath, 'ffmpeg'));
    }
    dirs.push(
      join(desktopPackageRoot(), 'vendor', 'ffmpeg', `${process.platform}-${process.arch}`),
    );
    return dirs;
  },
};

function findBundledBinaryPath(binary: 'ffmpeg' | 'ffprobe'): string | undefined {
  const fileName = binaryFileName(binary);
  for (const dir of bundledFfmpegLookup.resolveDirs()) {
    const candidate = join(dir, fileName);
    if (isExistingFile(candidate)) return candidate;
  }
  return undefined;
}

interface ProbeTarget {
  readonly command: string;
  readonly env: NodeJS.ProcessEnv;
  readonly source: FfmpegSource;
  readonly binary: 'ffmpeg' | 'ffprobe';
}

async function probeBinary(
  target: ProbeTarget,
  signal?: AbortSignal,
): Promise<VerifiedFfmpeg | undefined> {
  const { command, env, source, binary } = target;
  signal?.throwIfAborted();
  const query = run(command, ['-version'], {
    env,
    timeout: 10_000,
    killSignal: 'SIGKILL',
    windowsHide: true,
  });
  // macOS 上 ENOENT 尚未回调时，Node 的 execFile signal 可能尝试终止未取得 PID 的子进程。
  const cancel = () => {
    if (query.child.pid) query.child.kill('SIGKILL');
  };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const { stdout, stderr } = await query;
    signal?.throwIfAborted();
    verifyFfmpegLicenseBanner(stdout + '\n' + stderr, binary);
    return { command, env, source };
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

async function probeFromPath(
  binary: 'ffmpeg' | 'ffprobe',
  signal?: AbortSignal,
): Promise<VerifiedFfmpeg | undefined> {
  const found = await probeBinary(
    { command: binary, env: process.env, source: 'path', binary },
    signal,
  );
  if (found) return found;
  const loginPath = await shellPath().catch(() => '');
  signal?.throwIfAborted();
  if (loginPath && loginPath !== process.env.PATH) {
    return probeBinary(
      {
        command: binary,
        env: {
          ...process.env,
          PATH: [process.env.PATH, loginPath].filter(Boolean).join(delimiter),
        },
        source: 'path',
        binary,
      },
      signal,
    );
  }
  return undefined;
}

/**
 * 按「设置路径 → LINETEST_FFMPEG_PATH → 随包附带 → PATH → 登录 shell PATH」顺序定位并校验 FFmpeg。
 * - 显式配置或环境变量路径缺失时返回 undefined，不静默回退；
 * - 随包附带文件缺失时自动跳过进入 PATH，但文件存在且许可证不合规时必须直接抛错；
 * - 任意来源命中后均经 `verifyFfmpegLicenseBanner` 校验。
 */
export async function findVerifiedFfmpeg(
  preferredPath?: string,
  signal?: AbortSignal,
): Promise<VerifiedFfmpeg | undefined> {
  signal?.throwIfAborted();
  const configured = preferredPath?.trim();
  if (configured) {
    return probeBinary(
      { command: configured, env: process.env, source: 'configured', binary: 'ffmpeg' },
      signal,
    );
  }
  const envPath = process.env.LINETEST_FFMPEG_PATH?.trim();
  if (envPath) {
    return probeBinary(
      { command: envPath, env: process.env, source: 'env', binary: 'ffmpeg' },
      signal,
    );
  }
  const bundledPath = findBundledBinaryPath('ffmpeg');
  if (bundledPath) {
    // 随包二进制已存在时必须通过许可证校验，横幅不合规或执行异常一律抛错，严禁静默回退到 PATH。
    return probeBinary(
      { command: bundledPath, env: process.env, source: 'bundled', binary: 'ffmpeg' },
      signal,
    );
  }
  return probeFromPath('ffmpeg', signal);
}

/**
 * 按「已解析 FFmpeg 同目录 → 随包附带 → PATH → 登录 shell PATH」顺序定位并校验 FFprobe。
 * - 支持传入已解析的 `VerifiedFfmpeg` 或设置里的 `ffmpegPath`；未传时也会参考 `LINETEST_FFMPEG_PATH`；
 * - 同目录存在 `ffprobe` 时优先校验并返回；缺失则依次回退随包附带与 PATH；
 * - 任意一级命中但横幅不合规时均抛错，不静默跳过。
 */
export async function findVerifiedFfprobe(
  preferredFfmpeg?: string | VerifiedFfmpeg,
  signal?: AbortSignal,
): Promise<VerifiedFfmpeg | undefined> {
  signal?.throwIfAborted();
  let ffmpegRef: { command: string; env: NodeJS.ProcessEnv; source: FfmpegSource } | undefined;
  if (typeof preferredFfmpeg === 'object' && preferredFfmpeg !== null) {
    ffmpegRef = preferredFfmpeg;
  } else {
    const configured = preferredFfmpeg?.trim();
    if (configured) {
      ffmpegRef = { command: configured, env: process.env, source: 'configured' };
    } else {
      const envPath = process.env.LINETEST_FFMPEG_PATH?.trim();
      if (envPath) {
        ffmpegRef = { command: envPath, env: process.env, source: 'env' };
      }
    }
  }

  if (ffmpegRef && ffmpegRef.command !== basename(ffmpegRef.command)) {
    const siblingProbe = join(dirname(ffmpegRef.command), binaryFileName('ffprobe'));
    if (isExistingFile(siblingProbe)) {
      return probeBinary(
        { command: siblingProbe, env: ffmpegRef.env, source: ffmpegRef.source, binary: 'ffprobe' },
        signal,
      );
    }
  }

  const bundledProbe = findBundledBinaryPath('ffprobe');
  if (bundledProbe) {
    return probeBinary(
      { command: bundledProbe, env: process.env, source: 'bundled', binary: 'ffprobe' },
      signal,
    );
  }

  return probeFromPath('ffprobe', signal);
}
