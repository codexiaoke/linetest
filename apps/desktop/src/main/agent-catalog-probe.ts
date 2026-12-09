import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import {
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
  type SessionConfigOption,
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
} from './agent-process.js';
import { writeFileAtomic } from './atomic-fs.js';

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
  signal.throwIfAborted();
  const dirs = await agentSearchDirs();
  signal.throwIfAborted();
  const agent = resolveAgent(target, dirs, resolution);
  const cwd = mkdtempSync(join(tmpdir(), 'linetest-acp-probe-'));
  let child: ReturnType<typeof launchAgent> | undefined;
  let connection: ReturnType<ReturnType<typeof client>['connect']> | undefined;
  const combined = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  try {
    const isPi =
      agent.id === 'pi' || /^pi-acp(?:\.(?:exe|cmd|[cm]?js))?$/i.test(basename(agent.file));
    const isCodex =
      agent.id === 'codex' || /^codex-acp(?:\.(?:exe|cmd|[cm]?js))?$/i.test(basename(agent.file));
    const isClaude =
      agent.id === 'claude' ||
      /^claude-agent-acp(?:\.(?:exe|cmd|[cm]?js))?$/i.test(basename(agent.file));
    const codexCli =
      isCodex && !process.env.CODEX_PATH ? resolveCodexCli(dirs, dirname(agent.file)) : undefined;
    const claudeCli =
      isClaude && !process.env.CLAUDE_CODE_EXECUTABLE
        ? resolveClaudeCli(dirs, dirname(agent.file))
        : undefined;
    const extraEnv = isPi
      ? preparePiProbeEnv(cwd, dirs)
      : codexCli
        ? { CODEX_PATH: codexCli }
        : claudeCli
          ? { CLAUDE_CODE_EXECUTABLE: claudeCli }
          : {};
    child = launchAgent(cwd, agent, dirs, extraEnv);
    child.stderr.resume();
    child.on('error', (error) => connection?.close(error));
    const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout));
    connection = client()
      .onNotification('session/update', () => {})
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
    const session = await connection.agent.request(
      'session/new',
      { cwd, mcpServers: [] },
      callOpts,
    );
    return normalizeSessionConfigs(session.configOptions ?? []);
  } finally {
    connection?.close();
    if (child) await terminateAgent(child).catch(() => {});
    rmSync(cwd, { recursive: true, force: true });
  }
}
