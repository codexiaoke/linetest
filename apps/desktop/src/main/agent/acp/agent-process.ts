import {
  BUILTIN_DIRECTOR,
  type AgentAdapterSource,
  type AgentChannelAvailability,
  type PreferredAgent,
} from '@linetest/contracts';
import { builtinFiles } from '../builtin/builtin-director.js';
import {
  AGENT_PRESET_SPECS,
  defaultBundledAdaptersDir,
  defaultManagedAdaptersDir,
  managedAdapterBinDir,
  matchAgentPresetSpec,
  resolveBundledAdapterFile,
  type AgentPresetSpec,
} from './agent-adapters.js';
import {
  agentSearchDirs,
  builtinSystemEnvironment,
  electronNodeExecutable,
  launchAgent,
  resolveClaudeCli,
  resolveCliExecutable,
  resolveCodexCli,
  resolveExecutable,
  terminateAgent,
  type ResolvedAgentProcess,
  type ResolvedExecutable,
} from './agent-executable.js';

export {
  agentSearchDirs,
  builtinSystemEnvironment,
  electronNodeExecutable,
  launchAgent,
  resolveClaudeCli,
  resolveCliExecutable,
  resolveCodexCli,
  resolveExecutable,
  terminateAgent,
  type ResolvedAgentProcess,
  type ResolvedExecutable,
};

/** ACP 适配器解析可选项；测试可通过显式传入临时目录或 null 与用户本机环境完全隔离。 */
export interface AgentResolutionOptions {
  /** 随包内置适配器目录；传 null 显式禁用内置适配器，省略时自动定位。 */
  bundledAdaptersDir?: string | null;
  /** 应用私有托管适配器根目录（默认 ~/.linetest/agents）；传 null 显式禁用托管目录。 */
  managedAdaptersDir?: string | null;
}

interface ResolvedAdapterDirs {
  readonly bundledDir: string | undefined;
  readonly managedDir: string | undefined;
}

function resolveDirsOption(options?: AgentResolutionOptions): ResolvedAdapterDirs {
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

function resolvePresetExecutable(
  spec: AgentPresetSpec,
  dirs: string[],
  resolvedDirs: ResolvedAdapterDirs,
): {
  executable?: ResolvedExecutable;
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
    const agent = { id: spec.agent.id, command: spec.agent.command, args: [...spec.agent.args] };
    if (result.executable && result.adapterSource) {
      return {
        id: spec.id,
        agent,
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
        agent,
        cliCommand: spec.cliCommand,
        cliInstalled: true,
        status: 'needs_adapter',
        canPrepareAdapter: Boolean(spec.managedPackage),
        preparing: false,
      };
    }
    return {
      id: spec.id,
      agent,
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

function resolveBuiltinAgent(
  preferred: PreferredAgent,
  options?: AgentResolutionOptions,
): ResolvedAgentProcess {
  const files = builtinFiles(options?.bundledAdaptersDir);
  if (!files) throw new Error('内置导演随包文件缺失，请重新安装 Linetest');
  if (preferred.command !== BUILTIN_DIRECTOR.command || preferred.args.length) {
    throw new Error('内置导演仅支持随包启动命令');
  }
  return {
    file: files.adapter,
    command: electronNodeExecutable(),
    prefix: [files.adapter],
    id: BUILTIN_DIRECTOR.id,
    args: [],
    spec: BUILTIN_DIRECTOR,
    adapterSource: 'bundled',
  };
}

function resolvePreferredAgent(
  preferred: PreferredAgent,
  dirs: string[],
  resolvedDirs: ResolvedAdapterDirs,
  options?: AgentResolutionOptions,
): ResolvedAgentProcess {
  if (preferred.id === BUILTIN_DIRECTOR.id) return resolveBuiltinAgent(preferred, options);
  const spec = { id: preferred.id, command: preferred.command, args: [...preferred.args] };
  const presetSpec = matchAgentPresetSpec(preferred);
  if (presetSpec) {
    const resolved = resolvePresetExecutable(presetSpec, dirs, resolvedDirs);
    if (resolved.executable) {
      return {
        ...resolved.executable,
        id: preferred.id,
        args: preferred.args,
        adapterSource: resolved.adapterSource,
        spec,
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
  if (!executable) throw new Error('未找到可运行的 ACP 智能体：' + preferred.command);
  return {
    ...executable,
    id: preferred.id,
    args: preferred.args,
    adapterSource: 'system',
    spec,
  };
}

/** 首选命令解析失败时明确报错；解析预设通道时自动按「系统 > 托管 > 内置」顺序回退。 */
export function resolveAgent(
  preferred: PreferredAgent | null,
  dirs: string[],
  options?: AgentResolutionOptions,
): ResolvedAgentProcess {
  const resolvedDirs = resolveDirsOption(options);
  if (preferred) return resolvePreferredAgent(preferred, dirs, resolvedDirs, options);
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
