import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { accessSync, constants, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, delimiter, extname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { shellPath } from 'shell-path';
import { AGENT_PRESETS, type PreferredAgent } from '@linetest/contracts';

/** GUI 启动时继承的 PATH 可能很短；保留显式优先级并补齐登录环境和常用安装目录。 */
export async function agentSearchDirs() {
  const login = process.platform === 'win32' ? '' : await shellPath().catch(() => '');
  return [
    ...new Set(
      [
        ...(process.env.PATH ?? '').split(delimiter),
        ...login.split(delimiter),
        join(homedir(), '.local', 'bin'),
        dirname(process.execPath),
        ...(process.platform === 'win32' ? [] : ['/opt/homebrew/bin', '/usr/local/bin']),
      ].filter(isAbsolute),
    ),
  ];
}
/** 解析普通可执行文件或可读 JS 入口；Windows 的 npm 命令垫片直接解析到脚本，参数不经 cmd 求值。 */
export function resolveExecutable(command: string, dirs: string[]) {
  const paths = isAbsolute(command) ? [command] : dirs.map((dir) => join(dir, command));
  // npm 在同一目录生成 POSIX 和 Windows 两种垫片，Windows 不能把无后缀的 sh 脚本当成 EXE。
  const suffixes = process.platform === 'win32' && !extname(command) ? ['.exe', '.cmd', ''] : [''];
  for (const path of paths) {
    for (const suffix of suffixes) {
      const file = path + suffix;
      try {
        if (!statSync(file).isFile()) continue;
        let entry = realpathSync(file);
        if (process.platform === 'win32' && /\.cmd$/i.test(entry)) {
          const script = readFileSync(entry, 'utf8').match(
            /"%(?:dp0%|~dp0)[\\/]?([^"%\r\n]*\.[cm]?js)"/i,
          )?.[1];
          if (!script) continue;
          entry = realpathSync(join(dirname(file), script));
        }
        const js = /\.[cm]?js$/i.test(entry) || /\.[cm]?js$/i.test(file);
        accessSync(entry, js ? constants.R_OK : constants.X_OK);
        return { file, command: js ? process.execPath : file, prefix: js ? [entry] : [] };
      } catch {
        // 当前目录的候选可能不可读、不是可执行文件，继续探测后续安装位置。
      }
    }
  }
}
/** 为外部 codex-acp 解析可用的本机 codex CLI 路径（跳过缺失平台可选二进制的残缺垫片）。 */
export function resolveCodexCli(dirs: string[], skipDir?: string) {
  for (const dir of dirs) {
    if (skipDir && dir === skipDir) continue;
    const found = resolveExecutable('codex', [dir]);
    if (found) return found.file;
  }
}
/** 探测本机已安装的预设 ACP 适配器，按优先级返回实际可执行的通道列表。 */
export function detectInstalledAgents(dirs: string[]): PreferredAgent[] {
  return AGENT_PRESETS.filter((candidate) => Boolean(resolveExecutable(candidate.command, dirs)));
}
/** 首选命令解析失败时明确报错；只有自动模式才继续尝试其它智能体。 */
export function resolveAgent(preferred: PreferredAgent | null, dirs: string[]) {
  for (const candidate of preferred ? [preferred] : AGENT_PRESETS) {
    const executable = resolveExecutable(candidate.command, dirs);
    if (executable)
      return {
        ...executable,
        id: candidate.id,
        args: candidate.args,
        /** 规范化的通道标识与启动命令（未被解析为 node/绝对路径），用于匹配本地配置缓存键。 */
        spec: { id: candidate.id, command: candidate.command, args: [...candidate.args] },
      };
  }
  throw new Error('未找到可运行的 ACP 智能体' + (preferred ? '：' + preferred.command : ''));
}
/** 同步登记子进程所有权，JS 入口借用 Electron 的 Node 模式；命令与参数始终分别传递。 */
export function launchAgent(
  cwd: string,
  agent: ReturnType<typeof resolveAgent>,
  dirs: string[],
  extraEnv: NodeJS.ProcessEnv = {},
) {
  return spawn(agent.command, [...agent.prefix, ...agent.args], {
    cwd,
    env: {
      ...process.env,
      PATH: dirs.join(delimiter),
      ...extraEnv,
      ...(agent.prefix.length ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    },
    stdio: 'pipe',
    detached: process.platform !== 'win32',
    windowsHide: true,
  });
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
  const denied = (error: unknown) =>
    error instanceof Error && 'code' in error && error.code === 'EPERM';
  const kill = (signal: NodeJS.Signals) => {
    try {
      process.kill(-pid, signal);
    } catch (e) {
      // BSD 可对已回收组长的终态进程组返回 EPERM；活进程的权限错误仍须报告。
      if (!(
        e instanceof Error &&
        'code' in e &&
        (e.code === 'ESRCH' || (denied(e) && hasExited()))
      ))
        throw e;
    }
  };
  let onExit: (() => void) | undefined;
  const exited = new Promise<void>((resolve) => {
    if (hasExited()) resolve();
    else {
      onExit = resolve;
      child.once('exit', onExit);
    }
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    const grace = Promise.race([
      exited,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 500);
      }),
    ]);
    try {
      kill('SIGTERM');
    } catch (error) {
      // 课节切换时，退出过快的组长可能先让 BSD 返回 EPERM，Node 随后才送达退出事件。
      if (!denied(error)) throw error;
      await grace;
      if (!hasExited()) throw error;
    }
    await grace;
    kill('SIGKILL');
    await exited;
  } finally {
    clearTimeout(timer);
    if (onExit) child.off('exit', onExit);
  }
}
