import { spawn, spawnSync, execFile, type ChildProcess } from 'node:child_process';
import { accessSync, constants, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, delimiter, extname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { shellPath } from 'shell-path';
import { BUILTIN_DIRECTOR } from '@linetest/contracts';
import { builtinFiles } from './builtin-director.js';
import type {
  AgentAdapterSource,
  AgentChannelAvailability,
  PreferredAgent,
} from '@linetest/contracts';
import {
  AGENT_PRESET_SPECS,
  defaultBundledAdaptersDir,
  defaultManagedAdaptersDir,
  managedAdapterBinDir,
  matchAgentPresetSpec,
  resolveBundledAdapterFile,
  type AgentPresetSpec,
} from './agent-adapters.js';

/** ACP 适配器解析可选项；测试可通过显式传入临时目录或 null 与用户本机环境完全隔离。 */
export interface AgentResolutionOptions {
  /** 随包内置适配器目录；传 null 显式禁用内置适配器，省略时自动定位。 */
  bundledAdaptersDir?: string | null;
  /** 应用私有托管适配器根目录（默认 ~/.linetest/agents）；传 null 显式禁用托管目录。 */
  managedAdaptersDir?: string | null;
}

function resolveDirsOption(options?: AgentResolutionOptions) {
  return {
    bundledDir:
      options?.bundledAdaptersDir === undefined
        ? defaultBundledAdaptersDir()
        : (options.bundledAdaptersDir ?? undefined),
    managedDir:
      options?.managedAdaptersDir === undefined
        ? defaultManagedAdaptersDir()
        : (options.managedAdaptersDir ?? undefined),
  };
}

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
/**
 * macOS 上直接以主包 `Contents/MacOS/<App>` + `ELECTRON_RUN_AS_NODE=1` 拉起后台脚本会触发
 * LaunchServices 在 Dock 栏弹出额外的 `exec` 图标；改用同包内声明了 `LSUIElement=true` 的
 * `<App> Helper.app` 可执行文件运行 Node 兼容模式，既保持随包内置又不会弹出多余 Dock 图标。
 */
export function electronNodeExecutable(
  execPath = process.execPath,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === 'darwin' && basename(dirname(execPath)) === 'MacOS') {
    const appName = basename(execPath);
    const helper = join(
      dirname(dirname(execPath)),
      'Frameworks',
      `${appName} Helper.app`,
      'Contents',
      'MacOS',
      `${appName} Helper`,
    );
    if (statSync(helper, { throwIfNoEntry: false })?.isFile()) return helper;
  }
  return execPath;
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
        return {
          file,
          command: js ? electronNodeExecutable() : file,
          prefix: js ? [entry] : [],
        };
      } catch {
        // 当前目录的候选可能不可读、不是可执行文件，继续探测后续安装位置。
      }
    }
  }
}
/**
 * 按搜索路径解析指定本机 CLI。适配器所在目录可能只有缺失平台二进制的残缺垫片，因此优先用其他目录；
 * 但 npm 全局安装会把适配器和 CLI 放进同一个 bin 目录，其他目录都没有时，该目录里能跑通 `--version`
 * 的 CLI 仍然可用。否则适配器会退回自带的旧版 CLI，用户本机新版支持的模型会被拒绝。
 */
export function resolveCliExecutable(
  command: string,
  dirs: string[],
  skipDir?: string,
  runs: (found: NonNullable<ReturnType<typeof resolveExecutable>>) => boolean = cliRuns,
) {
  for (const dir of dirs) {
    if (skipDir && dir === skipDir) continue;
    const found = resolveExecutable(command, [dir]);
    if (found) return found.file;
  }
  if (!skipDir || !dirs.includes(skipDir)) return undefined;
  const sibling = resolveExecutable(command, [skipDir]);
  return sibling && runs(sibling) ? sibling.file : undefined;
}
/** 同步试跑 `--version`，确认候选 CLI 不是残缺垫片；只在回退到适配器同目录时调用。 */
function cliRuns(found: NonNullable<ReturnType<typeof resolveExecutable>>) {
  const result = spawnSync(found.command, [...found.prefix, '--version'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: 'ignore',
    timeout: 5_000,
    windowsHide: true,
  });
  return result.status === 0;
}
/** 为外部或内置 codex-acp 解析可用的本机 codex CLI 路径（跳过缺失平台可选二进制的残缺垫片）。 */
export function resolveCodexCli(dirs: string[], skipDir?: string) {
  return resolveCliExecutable('codex', dirs, skipDir);
}
/** 为外部或私有托管 claude-agent-acp 解析可用的本机 claude CLI 路径。 */
export function resolveClaudeCli(dirs: string[], skipDir?: string) {
  return resolveCliExecutable('claude', dirs, skipDir);
}

function resolvePresetExecutable(
  spec: AgentPresetSpec,
  dirs: string[],
  resolvedDirs: { bundledDir: string | undefined; managedDir: string | undefined },
): {
  executable?: NonNullable<ReturnType<typeof resolveExecutable>>;
  adapterSource?: AgentAdapterSource;
  cliInstalled: boolean;
} {
  const direct = resolveExecutable(spec.agent.command, dirs);
  const cliInstalled = spec.nativeAcp
    ? Boolean(direct)
    : Boolean(resolveExecutable(spec.cliCommand, dirs));
  if (direct) {
    return {
      executable: direct,
      adapterSource: spec.nativeAcp ? 'native' : 'system',
      cliInstalled,
    };
  }
  // 只有确认用户本机已安装对应 CLI 本体，才启用应用托管或随包内置适配器，避免误报可用。
  if (!spec.nativeAcp && cliInstalled) {
    const managedBin = managedAdapterBinDir(resolvedDirs.managedDir, spec.id);
    if (managedBin && spec.managedPackage) {
      const managed = resolveExecutable(spec.managedPackage.binName, [managedBin]);
      if (managed) {
        return { executable: managed, adapterSource: 'managed', cliInstalled: true };
      }
    }
    const bundledFile = resolveBundledAdapterFile(spec.id, resolvedDirs.bundledDir);
    if (bundledFile) {
      const bundled = resolveExecutable(bundledFile, []);
      if (bundled) {
        return { executable: bundled, adapterSource: 'bundled', cliInstalled: true };
      }
    }
  }
  return { cliInstalled };
}

/** 诊断所有预设 ACP 通道的本机 CLI 安装情况及生效适配器来源。 */
export function inspectAgentAvailability(
  dirs: string[],
  options?: AgentResolutionOptions,
): AgentChannelAvailability[] {
  const resolvedDirs = resolveDirsOption(options);
  return AGENT_PRESET_SPECS.map((spec) => {
    const result = resolvePresetExecutable(spec, dirs, resolvedDirs);
    if (result.executable && result.adapterSource) {
      return {
        id: spec.id,
        agent: { id: spec.agent.id, command: spec.agent.command, args: [...spec.agent.args] },
        cliCommand: spec.cliCommand,
        cliInstalled: result.cliInstalled,
        status: 'ready',
        adapterSource: result.adapterSource,
        canPrepareAdapter: false,
        preparing: false,
      };
    }
    if (result.cliInstalled) {
      return {
        id: spec.id,
        agent: { id: spec.agent.id, command: spec.agent.command, args: [...spec.agent.args] },
        cliCommand: spec.cliCommand,
        cliInstalled: true,
        status: 'needs_adapter',
        canPrepareAdapter: Boolean(spec.managedPackage),
        preparing: false,
      };
    }
    return {
      id: spec.id,
      agent: { id: spec.agent.id, command: spec.agent.command, args: [...spec.agent.args] },
      cliCommand: spec.cliCommand,
      cliInstalled: false,
      status: 'missing_cli',
      canPrepareAdapter: false,
      preparing: false,
    };
  });
}

/** 探测本机可直接运行的预设 ACP 通道（含系统适配器、私有托管适配器、随包内置适配器与原生 ACP）。 */
export function detectInstalledAgents(
  dirs: string[],
  options?: AgentResolutionOptions,
): PreferredAgent[] {
  return inspectAgentAvailability(dirs, options)
    .filter((item) => item.status === 'ready')
    .map((item) => item.agent);
}

/** 首选命令解析失败时明确报错；解析预设通道时自动按「系统 > 托管 > 内置」顺序回退。 */
export function resolveAgent(
  preferred: PreferredAgent | null,
  dirs: string[],
  options?: AgentResolutionOptions,
) {
  const resolvedDirs = resolveDirsOption(options);
  if (preferred) {
    if (preferred.id === BUILTIN_DIRECTOR.id) {
      const files = builtinFiles(options?.bundledAdaptersDir);
      if (!files) throw new Error('内置导演随包文件缺失，请重新安装 Linetest');
      if (preferred.command !== BUILTIN_DIRECTOR.command || preferred.args.length)
        throw new Error('内置导演仅支持随包启动命令');
      return {
        file: files.adapter,
        command: electronNodeExecutable(),
        prefix: [files.adapter],
        id: BUILTIN_DIRECTOR.id,
        args: [],
        spec: BUILTIN_DIRECTOR,
        adapterSource: 'bundled' as const,
      };
    }
    const presetSpec = matchAgentPresetSpec(preferred);
    if (presetSpec) {
      const resolved = resolvePresetExecutable(presetSpec, dirs, resolvedDirs);
      if (resolved.executable) {
        return {
          ...resolved.executable,
          id: preferred.id,
          args: preferred.args,
          adapterSource: resolved.adapterSource,
          /** 规范化的通道标识与启动命令（未被解析为 node/绝对路径），用于匹配本地配置缓存键。 */
          spec: { id: preferred.id, command: preferred.command, args: [...preferred.args] },
        };
      }
      if (resolved.cliInstalled && presetSpec.managedPackage) {
        throw new Error(
          `未找到可运行的 ACP 智能体：${preferred.command}（已检测到本机 ${presetSpec.cliCommand} CLI，请在「设置 → AI 助手」点击准备适配器）`,
        );
      }
      if (!resolved.cliInstalled) {
        throw new Error(
          `未找到可运行的 ACP 智能体：${preferred.command}（未检测到本机 ${presetSpec.cliCommand} CLI，请先安装并登录 ${presetSpec.cliCommand}）`,
        );
      }
      throw new Error('未找到可运行的 ACP 智能体：' + preferred.command);
    }
    const executable = resolveExecutable(preferred.command, dirs);
    if (executable) {
      return {
        ...executable,
        id: preferred.id,
        args: preferred.args,
        adapterSource: 'system' as AgentAdapterSource,
        /** 规范化的通道标识与启动命令（未被解析为 node/绝对路径），用于匹配本地配置缓存键。 */
        spec: { id: preferred.id, command: preferred.command, args: [...preferred.args] },
      };
    }
    throw new Error('未找到可运行的 ACP 智能体：' + preferred.command);
  }
  for (const spec of AGENT_PRESET_SPECS) {
    const resolved = resolvePresetExecutable(spec, dirs, resolvedDirs);
    if (resolved.executable) {
      return {
        ...resolved.executable,
        id: spec.agent.id,
        args: spec.agent.args,
        adapterSource: resolved.adapterSource,
        /** 规范化的通道标识与启动命令（未被解析为 node/绝对路径），用于匹配本地配置缓存键。 */
        spec: { id: spec.agent.id, command: spec.agent.command, args: [...spec.agent.args] },
      };
    }
  }
  const needsAdapter = inspectAgentAvailability(dirs, options).filter(
    (item) => item.status === 'needs_adapter',
  );
  if (needsAdapter.length > 0) {
    const clis = needsAdapter.map((item) => item.cliCommand).join(' / ');
    throw new Error(
      `未找到可直接运行的 ACP 智能体（已检测到本机 ${clis} CLI，请在「设置 → AI 助手」点击准备适配器）`,
    );
  }
  throw new Error(
    '未找到可运行的 ACP 智能体（未检测到本机 codex / claude / gemini / opencode / pi CLI）',
  );
}
/** 内置进程只继承操作系统启动所需变量，绝不透传 shell 中的凭据或 Node 选项。 */
export function builtinSystemEnvironment() {
  const env: NodeJS.ProcessEnv = {};
  // 企业代理与私有 CA 影响厂商 HTTPS 连接，保持会话和探测进程的网络配置一致。
  for (const name of [
    'SystemRoot',
    'ComSpec',
    'TEMP',
    'TMP',
    'TMPDIR',
    'LANG',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'NO_PROXY',
    'http_proxy',
    'https_proxy',
    'all_proxy',
    'no_proxy',
    'NODE_EXTRA_CA_CERTS',
    'SSL_CERT_FILE',
    'SSL_CERT_DIR',
  ]) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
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
      // 内置进程仅继承操作系统启动所需环境，用户的模型 Key、Pi 覆盖和 Node 启动选项均不进入会话。
      ...(agent.id === BUILTIN_DIRECTOR.id ? builtinSystemEnvironment() : process.env),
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
