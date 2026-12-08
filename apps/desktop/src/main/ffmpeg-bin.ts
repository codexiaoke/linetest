import { execFile } from 'node:child_process';
import { delimiter } from 'node:path';
import { promisify } from 'node:util';
import { shellPath } from 'shell-path';
import { verifyFfmpegLicenseBanner } from './ffmpeg-license.js';

const run = promisify(execFile);

/** 经 LGPL 许可证校验的本机 FFmpeg 可执行路径与运行环境。 */
export interface VerifiedFfmpeg {
  readonly command: string;
  readonly env: NodeJS.ProcessEnv;
}

/** 优先验证配置或调用方指定的 FFmpeg，其次使用环境变量和本机 PATH。缺失返回 undefined，不合规或超时抛出。 */
export async function findVerifiedFfmpeg(
  preferredPath?: string,
  signal?: AbortSignal,
): Promise<VerifiedFfmpeg | undefined> {
  signal?.throwIfAborted();
  const command = preferredPath ?? process.env.LINETEST_FFMPEG_PATH ?? 'ffmpeg';
  async function probe(env: NodeJS.ProcessEnv): Promise<VerifiedFfmpeg | undefined> {
    try {
      const { stdout, stderr } = await run(command, ['-version'], {
        env,
        signal,
        timeout: 10_000,
        killSignal: 'SIGKILL',
      });
      verifyFfmpegLicenseBanner(stdout + '\n' + stderr);
      return { command, env };
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
      throw error;
    }
  }
  const found = await probe(process.env);
  if (found || command !== 'ffmpeg') return found;
  const loginPath = await shellPath().catch(() => '');
  signal?.throwIfAborted();
  if (loginPath && loginPath !== process.env.PATH)
    return probe({
      ...process.env,
      PATH: [process.env.PATH, loginPath].filter(Boolean).join(delimiter),
    });
}
