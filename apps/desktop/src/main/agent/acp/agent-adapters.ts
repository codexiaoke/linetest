import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { AGENT_PRESETS, type PreferredAgent } from '@linetest/contracts';
import { desktopPackageRoot } from '../../infra/app-paths.js';

/** 单个预设 ACP 通道的本机 CLI 与适配器分发元信息。 */
export interface AgentPresetSpec {
  readonly id: string;
  readonly agent: PreferredAgent;
  /** 用户本机应已安装的 CLI 命令名。 */
  readonly cliCommand: string;
  /** CLI 本体是否原生内置 ACP 协议，无需外部适配器。 */
  readonly nativeAcp: boolean;
  /** 随安装包分发的纯 JS 单文件适配器文件名（位于 acp-adapters/）。 */
  readonly bundledFile?: string;
  /** 无法随包分发时，支持在应用私有目录按需安装的 npm 包规格。 */
  readonly managedPackage?: {
    readonly spec: string;
    readonly binName: string;
  };
}

/** 预设通道清单，严格保持与 AGENT_PRESETS 一致的探测优先级。 */
export const AGENT_PRESET_SPECS: readonly AgentPresetSpec[] = AGENT_PRESETS.map((agent) => {
  switch (agent.id) {
    case 'codex':
      return {
        id: agent.id,
        agent,
        cliCommand: 'codex',
        nativeAcp: false,
        bundledFile: 'codex-acp.mjs',
      };
    case 'pi':
      return {
        id: agent.id,
        agent,
        cliCommand: 'pi',
        nativeAcp: false,
        bundledFile: 'pi-acp.mjs',
      };
    case 'claude':
      return {
        id: agent.id,
        agent,
        cliCommand: 'claude',
        nativeAcp: false,
        // claude-agent-acp 依赖 Anthropic 商业许可 SDK，不随软件分发，仅在用户确认后按需安装到私有目录。
        managedPackage: {
          spec: '@agentclientprotocol/claude-agent-acp',
          binName: 'claude-agent-acp',
        },
      };
    case 'opencode':
      return {
        id: agent.id,
        agent,
        cliCommand: 'opencode',
        nativeAcp: true,
      };
    case 'gemini':
      return {
        id: agent.id,
        agent,
        cliCommand: 'gemini',
        nativeAcp: true,
      };
    case 'antigravity':
      return {
        id: agent.id,
        agent,
        cliCommand: 'agy',
        nativeAcp: true,
      };
    default:
      return {
        id: agent.id,
        agent,
        cliCommand: agent.command,
        nativeAcp: true,
      };
  }
});

/** 根据通道 ID 查找预设元信息。 */
export function findAgentPresetSpec(id: string): AgentPresetSpec | undefined {
  return AGENT_PRESET_SPECS.find((spec) => spec.id === id);
}

/** 判断启动配置是否精确对应某个内置预设通道（自定义命令不参与内置/托管适配器替换）。 */
export function matchAgentPresetSpec(
  agent: PreferredAgent | null | undefined,
): AgentPresetSpec | undefined {
  if (!agent) return undefined;
  return AGENT_PRESET_SPECS.find(
    (spec) =>
      spec.agent.id === agent.id &&
      spec.agent.command === agent.command &&
      spec.agent.args.length === agent.args.length &&
      spec.agent.args.every((arg, index) => arg === agent.args[index]),
  );
}

function isExistingDir(dir: string | undefined): dir is string {
  if (!dir) return false;
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function isExistingFile(file: string | undefined): file is string {
  if (!file) return false;
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** 定位随应用打包或本地构建生成的内置 ACP 适配器目录。 */
export function defaultBundledAdaptersDir(): string | undefined {
  const resources =
    'resourcesPath' in process && typeof process.resourcesPath === 'string'
      ? join(process.resourcesPath, 'acp-adapters')
      : undefined;
  const candidates = [
    resources,
    // 打包编译后与源码测试统一从 apps/desktop/out/acp-adapters 解析内置适配器目录。
    join(desktopPackageRoot(), 'out', 'acp-adapters'),
  ];
  return candidates.find(isExistingDir);
}

/** 返回应用私有托管适配器根目录（默认 ~/.linetest/agents）。 */
export function defaultManagedAdaptersDir(configDir?: string): string {
  return join(configDir ?? join(homedir(), '.linetest'), 'agents');
}

/** 解析指定预设的随包内置单文件适配器路径。 */
export function resolveBundledAdapterFile(
  id: string,
  bundledDir: string | null | undefined,
): string | undefined {
  if (!bundledDir) return undefined;
  const spec = findAgentPresetSpec(id);
  if (!spec?.bundledFile) return undefined;
  const candidate = join(bundledDir, spec.bundledFile);
  return isExistingFile(candidate) ? candidate : undefined;
}

/** 返回指定托管适配器的私有可执行文件目录（仅允许白名单内的预设通道 ID）。 */
export function managedAdapterBinDir(
  managedRoot: string | null | undefined,
  id: string,
): string | undefined {
  if (!managedRoot) return undefined;
  const spec = findAgentPresetSpec(id);
  if (!spec?.managedPackage) return undefined;
  return join(managedRoot, spec.id, 'node_modules', '.bin');
}

/** 可注入的托管适配器安装执行器，便于单测在临时目录离线验证。 */
export type ManagedAdapterInstaller = (input: {
  stageDir: string;
  packageSpec: string;
  dirs: string[];
  signal?: AbortSignal;
}) => Promise<void>;

/** 可执行文件解析回调（由 agent-process 注入，避免循环依赖）。 */
export type ExecutableResolver = (
  command: string,
  dirs: string[],
) => { file: string; command: string; prefix: string[] } | undefined;

interface SpawnPackageInstallInput {
  readonly command: string;
  readonly args: string[];
  readonly dirs: string[];
  readonly useElectronNode: boolean;
  readonly signal?: AbortSignal | undefined;
}

function spawnPackageInstall(input: SpawnPackageInstallInput): Promise<void> {
  const { command, args, dirs, useElectronNode, signal } = input;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('适配器安装已取消'));
      return;
    }
    const child = spawn(command, args, {
      env: {
        ...process.env,
        PATH: dirs.join(delimiter),
        ...(useElectronNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    child.stdout?.resume();
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-4000);
    });
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error('适配器下载超时，请检查网络连接后重试'));
    }, 180_000);
    const onAbort = () => {
      child.kill('SIGTERM');
      reject(new Error('适配器安装已取消'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', (error) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(error);
    });
    child.on('exit', (code, sig) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (code === 0) {
        resolve();
        return;
      }
      const tail = stderr.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' | ');
      reject(
        new Error(`安装适配器失败（退出码 ${code ?? sig ?? 'unknown'}）${tail ? `：${tail}` : ''}`),
      );
    });
  });
}

async function runAdapterPackageInstall(
  stageDir: string,
  packageSpec: string,
  options: {
    dirs: string[];
    resolveExecutable: ExecutableResolver;
    signal?: AbortSignal | undefined;
    installer?: ManagedAdapterInstaller | undefined;
  },
): Promise<void> {
  if (options.installer) {
    await options.installer({
      stageDir,
      packageSpec,
      dirs: options.dirs,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    return;
  }
  const npm = options.resolveExecutable('npm', options.dirs);
  const pnpm = npm ? undefined : options.resolveExecutable('pnpm', options.dirs);
  if (!npm && !pnpm) {
    throw new Error(`本机未找到 npm 或 pnpm，请先安装 Node.js 或手动执行 npm i -g ${packageSpec}`);
  }
  if (npm) {
    await spawnPackageInstall({
      command: npm.command,
      args: [
        ...npm.prefix,
        'install',
        '--no-audit',
        '--no-fund',
        '--omit=dev',
        '--prefix',
        stageDir,
        packageSpec,
      ],
      dirs: options.dirs,
      useElectronNode: npm.prefix.length > 0,
      signal: options.signal,
    });
    return;
  }
  if (pnpm) {
    await spawnPackageInstall({
      command: pnpm.command,
      args: [...pnpm.prefix, 'add', '--dir', stageDir, packageSpec],
      dirs: options.dirs,
      useElectronNode: pnpm.prefix.length > 0,
      signal: options.signal,
    });
  }
}

/**
 * 在应用私有目录中原子安装受支持通道的 ACP 适配器（当前用于 claude-agent-acp）：
 * 先在临时暂存目录安装并校验可执行入口，再原子切换目标目录，绝不污染用户全局环境。
 */
export async function prepareManagedAgentAdapter(
  agentId: string,
  options: {
    managedDir: string;
    dirs: string[];
    resolveExecutable: ExecutableResolver;
    signal?: AbortSignal;
    installer?: ManagedAdapterInstaller;
  },
): Promise<{ binPath: string }> {
  const spec = findAgentPresetSpec(agentId);
  if (!spec?.managedPackage) {
    throw new Error(`通道 ${agentId} 不需要或不支持托管安装适配器`);
  }
  const { spec: packageSpec, binName } = spec.managedPackage;
  if (!options.resolveExecutable(spec.cliCommand, options.dirs)) {
    throw new Error(
      `未检测到本机 ${spec.cliCommand} CLI，请先安装并登录 ${spec.cliCommand} 后再准备适配器`,
    );
  }
  mkdirSync(options.managedDir, { recursive: true, mode: 0o700 });
  const stageDir = mkdtempSync(join(options.managedDir, `.staging-${spec.id}-`));
  const targetDir = join(options.managedDir, spec.id);
  const backupDir = join(options.managedDir, `.backup-${spec.id}-${Date.now()}`);
  let movedOldToBackup = false;
  try {
    await runAdapterPackageInstall(stageDir, packageSpec, options);
    const stagedBin = options.resolveExecutable(binName, [join(stageDir, 'node_modules', '.bin')]);
    if (!stagedBin) throw new Error(`适配器已下载但未找到可执行入口 ${binName}`);
    if (isExistingDir(targetDir)) {
      renameSync(targetDir, backupDir);
      movedOldToBackup = true;
    }
    renameSync(stageDir, targetDir);
    if (movedOldToBackup) rmSync(backupDir, { recursive: true, force: true });
    const finalBin = options.resolveExecutable(binName, [join(targetDir, 'node_modules', '.bin')]);
    if (!finalBin) throw new Error(`适配器切换后未找到可执行入口 ${binName}`);
    return { binPath: finalBin.file };
  } catch (error) {
    if (movedOldToBackup && !isExistingDir(targetDir) && isExistingDir(backupDir)) {
      try {
        renameSync(backupDir, targetDir);
      } catch {
        // 回滚尽力恢复旧版本，原始错误继续上抛。
      }
    }
    rmSync(stageDir, { recursive: true, force: true });
    throw error;
  }
}
