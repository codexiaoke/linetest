import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { shellPath } from 'shell-path';
import type { AppConfig } from '@linetest/contracts';

const agents = [
  { id: 'opencode', command: 'opencode', args: ['acp'] },
  { id: 'claude', command: 'claude-agent-acp', args: [] },
  { id: 'codex', command: 'codex-acp', args: [] },
  { id: 'gemini', command: 'gemini', args: ['--acp'] },
];
/** 双击启动时补齐登录环境。命令始终以可执行文件与独立参数启动，不经 shell 求值。 */
export async function launchAgent(
  workDir: string,
  preferred: AppConfig['preferredAgent'],
  signal: AbortSignal,
) {
  const login = process.platform === 'win32' ? '' : await shellPath().catch(() => '');
  signal.throwIfAborted();
  const dirs = [
    ...new Set(
      [login, process.env.PATH ?? ''].flatMap((path) => path.split(delimiter)).filter(isAbsolute),
    ),
  ];
  for (const candidate of preferred ? [preferred] : agents) {
    const paths = isAbsolute(candidate.command)
      ? [candidate.command]
      : dirs.map((dir) => join(dir, candidate.command));
    for (const path of paths)
      for (const suffix of process.platform === 'win32' ? ['', '.exe'] : ['']) {
        const file = path + suffix;
        try {
          accessSync(file, constants.X_OK);
        } catch {
          continue;
        }
        return spawn(file, candidate.args, {
          cwd: workDir,
          env: { ...process.env, PATH: dirs.join(delimiter) },
          stdio: 'pipe',
          detached: process.platform !== 'win32',
          windowsHide: true,
        });
      }
  }
  throw new Error('未找到可运行的 ACP 智能体');
}
/** POSIX 的专属进程组包含工具桥；Windows 用 taskkill /T 回收后代。逾期强制结束。 */
export async function terminateAgent(child: ChildProcess) {
  const pid = child.pid;
  if (!pid) return;
  const hasExited = () => child.exitCode !== null || child.signalCode !== null;
  if (process.platform === 'win32') {
    if (hasExited()) return;
    try {
      await promisify(execFile)('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
        timeout: 5000,
      });
    } catch (error) {
      // taskkill 找不到 PID 时返回 128；权限、超时或启动错误仍须报告。
      if (hasExited() && error instanceof Error && 'code' in error && error.code === 128) return;
      throw error;
    }
    return;
  }
  const kill = (signal: NodeJS.Signals) => {
    try {
      process.kill(-pid, signal);
    } catch (e) {
      // BSD 可对已回收组长的终态进程组返回 EPERM；活进程的权限错误仍须报告。
      if (!(
        e instanceof Error &&
        'code' in e &&
        (e.code === 'ESRCH' || (e.code === 'EPERM' && hasExited()))
      ))
        throw e;
    }
  };
  kill('SIGTERM');
  const exited = new Promise<void>((resolve) => {
    if (hasExited()) resolve();
    else child.once('exit', () => resolve());
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      exited,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 500);
      }),
    ]);
    kill('SIGKILL');
    await exited;
  } finally {
    clearTimeout(timer);
  }
}
