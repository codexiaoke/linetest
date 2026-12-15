import { basename, dirname, join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { ndJsonStream, type ClientConnection, type McpServerStdio } from '@agentclientprotocol/sdk';
import type { VideoToolName } from '@linetest/contracts';
import type { AgentToolDefinition } from '@linetest/plugin-sdk';
import { builtinFiles } from '../builtin/builtin-director.js';
import type { BuiltinCatalog } from '../builtin/builtin-provider-catalog.js';
import { preparePiSession, type PiBuiltinRuntime } from '../builtin/pi-session.js';
import { builtInDirectorSkills } from '../session/skills-loader.js';
import { LINETEST_MCP_SERVER, type AcpHostOptions } from './acp-stream-utils.js';
import { isCodexAgent } from './agent-channel-catalog.js';
import {
  electronNodeExecutable,
  launchAgent,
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

function buildBuiltinRuntime(host: AcpHostOptions): {
  runtime: PiBuiltinRuntime;
  catalog: BuiltinCatalog;
} {
  const files = builtinFiles(host.agentResolution?.bundledAdaptersDir);
  const config = host.builtinDirector;
  if (!files || !config || !host.configDir) throw new Error('内置导演配置不完整');
  return {
    catalog: files.catalog,
    runtime: {
      ...files,
      config,
      systemPrompt: (host.skills ?? builtInDirectorSkills()).prompt('system'),
      directory: join(host.configDir, 'agents', 'builtin'),
    },
  };
}

export interface AgentLaunchSetup {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly isPi: boolean;
  readonly isCodex: boolean;
  readonly builtinCatalog?: BuiltinCatalog | undefined;
}

/** 按目标智能体类型准备隔离工作目录与受控环境变量（Pi / 内置导演 / Codex / Claude）。 */
export function prepareAgentLaunchSetup(input: {
  host: AcpHostOptions;
  agent: ResolvedAgentProcess;
  dirs: string[];
  bridge: ToolBridgeServer;
  mcp: McpServerStdio;
  pluginTools: readonly AgentToolDefinition[];
}): AgentLaunchSetup {
  const { host, agent, dirs, bridge, mcp, pluginTools } = input;
  const builtin = host.preferredAgent?.id === 'builtin';
  const fileBase = basename(agent.file);
  const isPi = agent.id === 'pi' || /^pi-acp(?:\.(?:exe|cmd|[cm]?js))?$/i.test(fileBase);
  const isCodex = isCodexAgent(agent.id, agent.file);
  const isClaude =
    agent.id === 'claude' || /^claude-agent-acp(?:\.(?:exe|cmd|[cm]?js))?$/i.test(fileBase);
  const cwd = isPi ? bridge.directory : host.directory;
  if (isPi) {
    const builtinRuntime = builtin ? buildBuiltinRuntime(host) : undefined;
    const env = preparePiSession(cwd, dirs, mcp, {
      extraToolNames: pluginTools.map((t) => t.name),
      builtin: builtinRuntime?.runtime,
    });
    return { cwd, env, isPi, isCodex, builtinCatalog: builtinRuntime?.catalog };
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
