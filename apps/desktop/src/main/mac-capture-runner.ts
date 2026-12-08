import { execFile, spawn } from 'node:child_process';
import { accessSync, constants, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { CaptureWindowSchema, type CaptureWindow } from '@linetest/contracts';
import { z } from 'zod';

const run = promisify(execFile);
const eventSchema = z.strictObject({ event: z.enum(['ready', 'completed']) });

/** 录制命令只接受宿主准备好的目标窗口和配对输出路径。 */
export interface CaptureTarget {
  windowId: number;
  output: string;
  events: string;
}
/** finished 在子进程及输出管道关闭后才结算；正常停止还须有完成回执。 */
export interface CaptureProcess {
  ready: Promise<void>;
  finished: Promise<void>;
  stop(): void;
  kill(): void;
}
/** 真实工具和离线测试共用同一生命周期。窗口枚举随工作台退出中止。 */
export interface CaptureRunner {
  list(signal: AbortSignal): Promise<CaptureWindow[]>;
  focusWindow(windowId: number, pid: number | undefined, signal: AbortSignal): Promise<void>;
  start(target: CaptureTarget): CaptureProcess;
}

function binary() {
  if (process.platform !== 'darwin') throw new Error('单窗口录制需要 macOS 14 或更高版本');
  const bundled =
    process.resourcesPath && join(process.resourcesPath, 'native', 'mac-capture', 'mac-capture');
  const file =
    process.env['LINETEST_MAC_CAPTURE_BIN']?.trim() ||
    (bundled && existsSync(bundled) ? bundled : undefined) ||
    fileURLToPath(
      new URL('../../../../native/mac-capture/.build/release/mac-capture', import.meta.url),
    );
  try {
    accessSync(file, constants.X_OK);
  } catch {
    throw new Error(
      '找不到可执行的 mac-capture，请在 native/mac-capture 运行 swift build -c release，或设置 LINETEST_MAC_CAPTURE_BIN',
    );
  }
  return file;
}

/** 宿主只启动独立 Swift 工具，不经 shell。取消时直接终止无后代的采集进程。 */
export const nativeCaptureRunner: CaptureRunner = {
  async list(signal) {
    const { stdout } = await run(binary(), ['list-windows', '--exclude-pid', String(process.pid)], {
      signal,
      timeout: 15_000,
      killSignal: 'SIGKILL',
    });
    return CaptureWindowSchema.array().parse(JSON.parse(stdout));
  },
  async focusWindow(windowId, pid, signal) {
    const args = ['focus-window', '--window-id', String(windowId)];
    if (pid !== undefined) args.push('--pid', String(pid));
    await run(binary(), args, { signal, timeout: 3000, killSignal: 'SIGKILL' });
  },
  start({ windowId, output, events }) {
    const child = spawn(
      binary(),
      [
        'record',
        '--window-id',
        String(windowId),
        '--output',
        output,
        '--events',
        events,
        '--fps',
        '30',
        '--exclude-pid',
        String(process.pid),
      ],
      { stdio: 'pipe' },
    );
    const lines = createInterface({ input: child.stdout });
    let onReady = () => {};
    const ready = new Promise<void>((resolve) => {
      onReady = resolve;
    });
    let state: 'starting' | 'recording' | 'completed' = 'starting';
    let error: Error | undefined;
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-8192);
    });
    child.once('error', (cause) => {
      error = cause;
    });
    // 子进程提前退出时写入端可能先报 EPIPE；最终错误随 close 一并返回。
    child.stdin.on('error', (cause) => {
      error ??= cause;
    });
    lines.on('line', (line) => {
      try {
        const { event } = eventSchema.parse(JSON.parse(line));
        if (event === 'ready' && state === 'starting') {
          state = 'recording';
          onReady();
        } else if (event === 'completed' && state === 'recording') state = 'completed';
        else throw new Error('录制工具回执顺序错误');
      } catch (cause) {
        error = new Error('录制工具返回了无效回执', { cause });
        child.kill('SIGKILL');
      }
    });
    const finished = new Promise<void>((resolve, reject) => {
      child.once('close', (code, signal) => {
        lines.close();
        if (code === 0 && state === 'completed' && !error) resolve();
        else
          reject(
            new Error(stderr.trim() || error?.message || '录制工具未正常完成：' + (signal ?? code)),
          );
      });
    });
    return {
      ready,
      finished,
      stop: () => {
        child.stdin.end('stop\n');
      },
      kill: () => {
        child.kill('SIGKILL');
      },
    };
  },
};
