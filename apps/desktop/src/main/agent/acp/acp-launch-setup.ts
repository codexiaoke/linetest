import { mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { z } from 'zod';
import { writeFileAtomic } from '../../infra/atomic-fs.js';
import { basename, dirname, join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { ndJsonStream, type ClientConnection, type McpServerStdio } from '@agentclientprotocol/sdk';
import { VideoToolSchemas, type VideoToolName } from '@linetest/contracts';
import type { AgentToolDefinition } from '@linetest/plugin-sdk';
import { LINETEST_MCP_SERVER, type AcpHostOptions } from './acp-stream-utils.js';
import { isCodexAgent } from './agent-channel-catalog.js';
import {
  electronNodeExecutable,
  launchAgent,
  resolveExecutable,
  resolveClaudeCli,
  resolveCodexCli,
  terminateAgent,
  type ResolvedAgentProcess,
} from './agent-process.js';
import { ToolBridgeServer } from './tool-bridge-server.js';

export function buildMcpServerConfig(
  host: AcpHostOptions,
  bridge: ToolBridgeServer,
): McpServerStdio {
  return {
    name: LINETEST_MCP_SERVER,
    command: electronNodeExecutable(),
    args: [host.bridgeEntry ?? fileURLToPath(new URL('./acp-bridge.js', import.meta.url))],
    env: [
      { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
      { name: 'LINETEST_SOCKET', value: bridge.address },
      { name: 'LINETEST_TOKEN', value: bridge.token },
    ],
  };
}

function disabledGlobalServers() {
  // Pi 会在启动时连接全局 MCP。仅取名称生成本次禁用项，不复制用户的命令、环境或凭据。
  const dir = process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi', 'agent');
  try {
    const raw = readFileSync(join(dir, 'mcp.json'), 'utf8').replace(/^\uFEFF/, '');
    const { mcpServers } = z
      .object({ mcpServers: z.record(z.string(), z.unknown()).optional() })
      .parse(JSON.parse(raw));
    return Object.fromEntries(
      Object.keys(mcpServers ?? {}).map((name) => [name, { enabled: false }]),
    );
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return {};
    throw new Error('无法读取 Pi 的全局 MCP 配置', { cause: error });
  }
}

export interface PreparePiSessionOptions {
  extraToolNames?: readonly string[] | undefined;
}

/** Pi 忽略 session/new 的 MCP 清单。只信任宿主创建的空目录，与用户作品和其中的扩展彻底隔离。 */
export function preparePiSession(
  directory: string,
  dirs: string[],
  bridge: McpServerStdio,
  options: PreparePiSessionOptions = {},
) {
  const { extraToolNames = [] } = options;
  const pi = resolveExecutable('pi', dirs);
  if (!pi) throw new Error('未找到 Pi 可执行文件');
  mkdirSync(join(directory, '.pi'), { mode: 0o700 });
  writeFileAtomic(
    join(directory, '.pi', 'mcp.json'),
    JSON.stringify({
      autoEnableCodemode: false,
      mcpServers: {
        ...disabledGlobalServers(),
        linetest: {
          command: bridge.command,
          args: bridge.args,
          exposure: 'direct',
          env: Object.fromEntries(bridge.env.map(({ name, value }) => [name, value])),
        },
      },
    }),
  );
  // --no-extensions 也会关闭内置 MCP。只重新加载 builtin:mcp，并限定模型的完整工具清单（含启用的插件工具）。
  const tools = [...new Set([...Object.keys(VideoToolSchemas), ...extraToolNames])]
    .map((name) => 'mcp__linetest__' + name)
    .join(',');
  const argv = [
    pi.command,
    ...pi.prefix,
    '--approve',
    '--no-builtin-tools',
    '--no-extensions',
    '-e',
    'builtin:mcp',
    '--tools',
    tools,
  ];
  const windows = process.platform === 'win32';
  const name = 'pi';
  const wrapper = join(directory, windows ? name + '.cmd' : name);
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
  return {
    PI_ACP_PI_COMMAND: wrapper,
    ...(pi.prefix.length ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
  };
}

export interface AgentLaunchSetup {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly isPi: boolean;
  readonly isCodex: boolean;
}

/** 按目标智能体类型准备隔离工作目录与受控环境变量（Pi / Codex / Claude）。 */
export function prepareAgentLaunchSetup(input: {
  host: AcpHostOptions;
  agent: ResolvedAgentProcess;
  dirs: string[];
  bridge: ToolBridgeServer;
  mcp: McpServerStdio;
  pluginTools: readonly AgentToolDefinition[];
}): AgentLaunchSetup {
  const { host, agent, dirs, bridge, mcp, pluginTools } = input;

  const fileBase = basename(agent.file);
  const isPi = agent.id === 'pi' || /^pi-acp(?:\.(?:exe|cmd|[cm]?js))?$/i.test(fileBase);
  const isCodex = isCodexAgent(agent.id, agent.file);
  const isClaude =
    agent.id === 'claude' || /^claude-agent-acp(?:\.(?:exe|cmd|[cm]?js))?$/i.test(fileBase);
  const cwd = isPi ? bridge.directory : host.directory;
  if (isPi) {
    const env = preparePiSession(cwd, dirs, mcp, {
      extraToolNames: pluginTools.map((t) => t.name),
    });
    return { cwd, env, isPi, isCodex };
  }
  const codexCli =
    isCodex && !process.env.CODEX_PATH ? resolveCodexCli(dirs, dirname(agent.file)) : undefined;
  const claudeCli =
    isClaude && !process.env.CLAUDE_CODE_EXECUTABLE
      ? resolveClaudeCli(dirs, dirname(agent.file))
      : undefined;
  const env: NodeJS.ProcessEnv = codexCli
    ? { CODEX_PATH: codexCli }
    : claudeCli
      ? { CLAUDE_CODE_EXECUTABLE: claudeCli }
      : {};
  return { cwd, env, isPi, isCodex };
}

/** 拉起工具桥与智能体子进程并建立 ACP NDJSON 连接，确保握手阶段取消和断线都能统一回收。 */
export async function launchConnectedAgent(input: {
  host: AcpHostOptions;
  agent: ResolvedAgentProcess;
  dirs: string[];
  lifetime: AbortSignal;
  callTool: (name: VideoToolName, input: unknown, signal: AbortSignal) => Promise<unknown>;
  turnSignal: () => AbortSignal | undefined;
  connectStream: (stream: ReturnType<typeof ndJsonStream>) => ClientConnection;
  onBridgeCreated: (bridge: ToolBridgeServer, listening: Promise<void>) => void;
  onProcessLaunched: (child: ReturnType<typeof launchAgent>, connection: ClientConnection) => void;
  onUnexpectedClose: () => void;
}) {
  const { host, agent, dirs, lifetime } = input;
  const pluginTools = host.pluginTools?.() ?? [];
  const bridge = new ToolBridgeServer(input.callTool, pluginTools, input.turnSignal);
  const listening = bridge.listen();
  input.onBridgeCreated(bridge, listening);
  await listening;
  lifetime.throwIfAborted();
  const mcp = buildMcpServerConfig(host, bridge);
  const setup = prepareAgentLaunchSetup({ host, agent, dirs, bridge, mcp, pluginTools });
  const codexPluginTools = setup.isCodex
    ? pluginTools.filter((t) => !t.requiresConfirmation).map((t) => t.name)
    : [];
  const child = launchAgent(setup.cwd, agent, dirs, setup.env);
  child.stderr.resume();
  const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout));
  const connection = input.connectStream(stream);
  input.onProcessLaunched(child, connection);
  child.on('error', (error) => connection.close(error));
  void connection.closed
    .then(() => {
      if (!lifetime.aborted) input.onUnexpectedClose();
    })
    .catch((e) => console.error(e));
  return { connection, mcp, setup, codexPluginTools };
}

/** 统一关闭 ACP 连接、等待工具桥监听结算、终止子进程并释放隔离临时目录。 */
export async function teardownAcpTransport(input: {
  connection?: ClientConnection | undefined;
  listening?: Promise<void> | undefined;
  child?: ReturnType<typeof launchAgent> | undefined;
  bridge?: ToolBridgeServer | undefined;
}): Promise<void> {
  input.connection?.close();
  // 切换可能发生在套接字监听尚未完成时；等绑定结算后再释放同一私有目录。
  await input.listening?.catch(() => {});
  try {
    if (input.child) await terminateAgent(input.child);
  } finally {
    await input.bridge?.close();
  }
}
