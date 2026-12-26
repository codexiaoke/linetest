import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import {
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
  type SessionConfigOption,
  type ClientConnection,
  type SessionNotification,
} from '@agentclientprotocol/sdk';
import type { PreferredAgent, SessionConfigItem } from '@linetest/contracts';
import {
  agentSearchDirs,
  launchAgent,
  resolveAgent,
  resolveClaudeCli,
  resolveCodexCli,
  resolveExecutable,
  terminateAgent,
  type AgentResolutionOptions,
  type ResolvedAgentProcess,
} from './agent-process.js';
import { writeFileAtomic } from '../../infra/atomic-fs.js';

/** 将 ACP 协议下发的原始会话配置归一化为工作台与本地缓存通用的只读条目。 */
export function normalizeSessionConfigs(
  options: readonly SessionConfigOption[],
): SessionConfigItem[] {
  return options.map((option) => {
    const choices =
      option.type === 'boolean'
        ? [
            { id: 'true', label: '开' },
            { id: 'false', label: '关' },
          ]
        : option.options
            .flatMap((group) => ('group' in group ? group.options : [group]))
            .map((o) => ({ id: o.value, label: o.name }));
    return {
      kind: 'session_config',
      id: option.id,
      label: option.name,
      value: String(option.currentValue),
      options: choices,
    };
  });
}

/** 为 Pi 后台探测生成零外部工具/扩展的隔离包装器，避免拉取模型目录时接触作品或全局 MCP。 */
function preparePiProbeEnv(directory: string, dirs: string[]): NodeJS.ProcessEnv {
  const pi = resolveExecutable('pi', dirs);
  if (!pi) throw new Error('未找到 Pi 可执行文件');
  const argv = [pi.command, ...pi.prefix, '--no-builtin-tools', '--no-extensions'];
  const windows = process.platform === 'win32';
  const wrapper = join(directory, windows ? 'pi.cmd' : 'pi');
  const quote = (arg: string) =>
    windows ? '"' + arg.replaceAll('%', '%%') + '"' : "'" + arg.replaceAll("'", "'\\''") + "'";
  const command = argv.map(quote).join(' ');
  writeFileAtomic(
    wrapper,
    windows
      ? '@echo off\r\nsetlocal DisableDelayedExpansion\r\n' + command + ' %*\r\n'
      : '#!/bin/sh\nexec ' + command + ' "$@"\n',
    { mode: 0o700 },
  );
  return { PI_ACP_PI_COMMAND: wrapper, ...(pi.prefix.length ? { ELECTRON_RUN_AS_NODE: '1' } : {}) };
}

function buildProbeExtraEnv(
  agent: ReturnType<typeof resolveAgent>,
  cwd: string,
  dirs: string[],
): NodeJS.ProcessEnv {
  const fileBase = basename(agent.file);
  if (agent.id === 'pi' || /^pi-acp(?:\.(?:exe|cmd|[cm]?js))?$/i.test(fileBase)) {
    return preparePiProbeEnv(cwd, dirs);
  }
  const isCodex = agent.id === 'codex' || /^codex-acp(?:\.(?:exe|cmd|[cm]?js))?$/i.test(fileBase);
  if (isCodex && !process.env.CODEX_PATH) {
    const codexCli = resolveCodexCli(dirs, dirname(agent.file));
    if (codexCli) return { CODEX_PATH: codexCli };
  }
  const isClaude =
    agent.id === 'claude' || /^claude-agent-acp(?:\.(?:exe|cmd|[cm]?js))?$/i.test(fileBase);
  if (isClaude && !process.env.CLAUDE_CODE_EXECUTABLE) {
    const claudeCli = resolveClaudeCli(dirs, dirname(agent.file));
    if (claudeCli) return { CLAUDE_CODE_EXECUTABLE: claudeCli };
  }
  return {};
}

/**
 * 轻量探测指定本机 ACP 通道可用的模型与思考深度目录：
 * 在独立临时目录完成一次 initialize + session/new 后立刻回收子进程与目录，不挂接业务工具桥。
 */
export async function probeAgentConfigs(
  target: PreferredAgent,
  signal: AbortSignal,
  timeoutMs = 15_000,
  resolution?: AgentResolutionOptions,
): Promise<SessionConfigItem[]> {
  return withIsolatedAgent({ target, signal, timeoutMs, resolution }, async ({ options }) =>
    normalizeSessionConfigs(options),
  );
}

export interface AcpAuthRequester {
  readonly agent: {
    request(
      method: 'authenticate',
      params: { methodId: string },
      options?: { cancellationSignal?: AbortSignal; stopWaitingOnCancel?: boolean },
    ): Promise<unknown>;
  };
}

/**
 * Antigravity（agy acp）需在 session/new 或 session/load 之前显式执行 ACP authenticate 以选择凭据来源；
 * 仅对 Antigravity 通道触发，不影响其他免显式认证的 ACP 适配器。
 */
export async function authenticateAcpIfNeeded(
  connection: AcpAuthRequester,
  agent: Pick<ResolvedAgentProcess, 'id' | 'file'>,
  init: {
    readonly agentInfo?: { readonly name?: string } | null | undefined;
    readonly authMethods?: readonly { readonly id: string }[] | null | undefined;
  },
  callOpts: { readonly cancellationSignal: AbortSignal; readonly stopWaitingOnCancel: boolean },
): Promise<void> {
  const isAntigravity =
    agent.id === 'antigravity' ||
    /^agy(?:\.(?:exe|cmd|bat))?$/i.test(basename(agent.file)) ||
    init.agentInfo?.name === 'Antigravity ACP Server';
  if (!isAntigravity) return;
  const methods = init.authMethods ?? [];
  const preferred =
    methods.find((m) => m.id === 'oauth-personal')?.id ?? methods[0]?.id ?? 'oauth-personal';
  try {
    await connection.agent.request('authenticate', { methodId: preferred }, callOpts);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (/authentication required|sign in|no browser|login|not authenticated/i.test(msg)) {
      throw new Error(
        'Antigravity 尚未登录，请先在终端运行 agy login（或 agy acp --login）完成登录后重连。',
        { cause: error },
      );
    }
    throw error;
  }
}

/** 探测和单次协作用独立空目录，不注册作品工具，也不继承任何会话权限。 */
export async function withIsolatedAgent<T>(
  input: {
    target: PreferredAgent;
    signal: AbortSignal;
    timeoutMs: number;
    resolution: AgentResolutionOptions | undefined;
    update?: (event: SessionNotification) => void;
  },
  run: (session: {
    connection: ClientConnection;
    sessionId: string;
    options: SessionConfigOption[];
  }) => Promise<T>,
): Promise<T> {
  const { target, signal, timeoutMs, resolution } = input;
  signal.throwIfAborted();
  const dirs = await agentSearchDirs();
  signal.throwIfAborted();
  const agent = resolveAgent(target, dirs, resolution);
  const cwd = mkdtempSync(join(tmpdir(), 'linetest-acp-probe-'));
  let child: ReturnType<typeof launchAgent> | undefined;
  let connection: ReturnType<ReturnType<typeof client>['connect']> | undefined;
  const combined = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  try {
    child = launchAgent(cwd, agent, dirs, buildProbeExtraEnv(agent, cwd, dirs));
    child.stderr.resume();
    child.on('error', (error) => connection?.close(error));
    const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout));
    connection = client()
      .onRequest('session/request_permission', async () => ({
        outcome: { outcome: 'cancelled' as const },
      }))
      .onNotification('session/update', ({ params }) => input.update?.(params))
      .connect(stream);
    const callOpts = { cancellationSignal: combined, stopWaitingOnCancel: true };
    const init = await connection.agent.request(
      'initialize',
      {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {
          session: { configOptions: { boolean: {} } },
        },
      },
      callOpts,
    );
    if (init.protocolVersion !== PROTOCOL_VERSION) throw new Error('ACP 协议版本不兼容');
    await authenticateAcpIfNeeded(connection, agent, init, callOpts);
    const session = await connection.agent.request(
      'session/new',
      { cwd, mcpServers: [] },
      callOpts,
    );
    signal.throwIfAborted();
    return await run({
      connection,
      sessionId: session.sessionId,
      options: session.configOptions ?? [],
    });
  } finally {
    connection?.close();
    if (child) await terminateAgent(child).catch(() => {});
    rmSync(cwd, { recursive: true, force: true });
  }
}
