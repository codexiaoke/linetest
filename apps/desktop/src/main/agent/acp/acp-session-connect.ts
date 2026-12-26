import {
  PROTOCOL_VERSION,
  type ClientConnection,
  type McpServerStdio,
  type NewSessionRequest,
  type SessionConfigOption,
} from '@agentclientprotocol/sdk';
import { z } from 'zod';
import {
  agentCacheKey,
  type PreferredAgent,
  type SessionConfigItem,
  type VideoToolName,
} from '@linetest/contracts';
import { launchConnectedAgent } from './acp-launch-setup.js';
import type { AcpHostOptions } from './acp-stream-utils.js';
import {
  agentSearchDirs,
  resolveAgent,
  type ResolvedAgentProcess,
  type launchAgent,
} from './agent-process.js';
import type { ToolBridgeServer } from './tool-bridge-server.js';

export const HANDSHAKE_TIMEOUT_MS = 30_000;

interface NegotiatedSession {
  readonly sessionId: string;
  readonly images: boolean;
  readonly nativeSteering: boolean;
  readonly primedGuide: boolean;
  readonly currentOptions: SessionConfigOption[];
}

async function tryLoadSavedSession(input: {
  connection: ClientConnection;
  savedSessionId: string;
  cwd: string;
  mcp: McpServerStdio;
  timeout: { cancellationSignal: AbortSignal; stopWaitingOnCancel: true };
  lifetime: AbortSignal;
}): Promise<{ sessionId: string; configOptions: SessionConfigOption[] }> {
  const { connection, savedSessionId, cwd, mcp, timeout, lifetime } = input;
  const loaded = await connection.agent.request(
    'session/load',
    { sessionId: savedSessionId, cwd, mcpServers: [mcp] },
    timeout,
  );
  lifetime.throwIfAborted();
  const configOptions =
    loaded &&
    typeof loaded === 'object' &&
    'configOptions' in loaded &&
    Array.isArray(loaded.configOptions)
      ? (loaded.configOptions as SessionConfigOption[])
      : [];
  return { sessionId: savedSessionId, configOptions };
}

async function openNewAcpSession(
  connection: ClientConnection,
  agent: ResolvedAgentProcess,
  sessionRequest: NewSessionRequest,
  timeout: { cancellationSignal: AbortSignal; stopWaitingOnCancel: true },
) {
  try {
    return await connection.agent.request('session/new', sessionRequest, timeout);
  } catch (error) {
    if (
      agent.id === 'antigravity' &&
      error instanceof Error &&
      /authentication required/i.test(error.message)
    ) {
      throw new Error('Antigravity 尚未登录，请先在终端运行 agy login 完成登录后重连。', {
        cause: error,
      });
    }
    throw error;
  }
}

/** 完成 initialize 与 session/load（或回退 session/new）握手。 */
async function negotiateAcpSession(input: {
  host: AcpHostOptions;
  connection: ClientConnection;
  agent: ResolvedAgentProcess;
  cwd: string;
  mcp: McpServerStdio;
  isPi: boolean;
  lifetime: AbortSignal;
  onReplayChange: (replaying: boolean) => void;
  onLoadFallback: () => void;
}): Promise<NegotiatedSession> {
  const { host, connection, agent, cwd, mcp, isPi, lifetime, onReplayChange, onLoadFallback } =
    input;
  const timeout = {
    cancellationSignal: AbortSignal.timeout(HANDSHAKE_TIMEOUT_MS),
    stopWaitingOnCancel: true as const,
  };
  const init = await connection.agent.request(
    'initialize',
    {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {
        fs: { readTextFile: true, writeTextFile: true },
        elicitation: { form: {} },
        session: { configOptions: { boolean: {} } },
      },
    },
    timeout,
  );
  if (init.protocolVersion !== PROTOCOL_VERSION) throw new Error('ACP 协议版本不兼容');
  const images = init.agentCapabilities?.promptCapabilities?.image ?? false;
  // 扩展声明在 initialize 顶层 _meta，续接历史会话也只认本次握手。
  const nativeSteering = z
    .object({ supported: z.literal(true) })
    .safeParse(init._meta?.steering).success;
  const agentKey = agentCacheKey(agent.spec);
  const saved = host.log.savedSession();

  // 适配器声明支持 loadSession 且上次会话归属同一通道时，优先续接历史上下文；失败自动回退新建。
  if (init.agentCapabilities?.loadSession && !isPi && saved && saved.agentKey === agentKey) {
    onReplayChange(true);
    try {
      const loaded = await tryLoadSavedSession({
        connection,
        savedSessionId: saved.sessionId,
        cwd,
        mcp,
        timeout,
        lifetime,
      });
      return {
        sessionId: loaded.sessionId,
        images,
        nativeSteering,
        primedGuide: true,
        currentOptions: loaded.configOptions,
      };
    } catch {
      onLoadFallback();
      host.log.clearSavedSession();
    } finally {
      onReplayChange(false);
    }
  }

  const sessionRequest: NewSessionRequest = { cwd, mcpServers: [mcp] };
  const session = await openNewAcpSession(connection, agent, sessionRequest, timeout);
  lifetime.throwIfAborted();
  return {
    sessionId: session.sessionId,
    images,
    nativeSteering,
    primedGuide: false,
    currentOptions: session.configOptions ?? [],
  };
}

function isOptionValueAllowed(live: SessionConfigOption, value: string): boolean {
  if (live.type === 'boolean') return value === 'true' || value === 'false';
  return live.options
    .flatMap((group) => ('group' in group ? group.options : [group]))
    .some((o) => o.value === value);
}

/** 尝试将 Codex 沙箱切回只读模式；失败时只写固定告警，不中断已有连接。 */
export function requestCodexReadOnlyMode(input: {
  connection: ClientConnection;
  sessionId: string;
  options: SessionConfigOption[];
  lifetime: AbortSignal;
  onWarn: (text: string) => void;
}): Promise<SessionConfigOption[]> {
  return (
    input.connection.agent
      .request(
        'session/set_config_option',
        { sessionId: input.sessionId, configId: 'mode', value: 'read-only' },
        { cancellationSignal: AbortSignal.timeout(10_000), stopWaitingOnCancel: true },
      )
      // 适配器错误可能含凭据，连接仍可使用，只记录固定提示。
      .catch(() => undefined)
      .then((result) => {
        if (result?.configOptions.find((o) => o.id === 'mode')?.currentValue === 'read-only') {
          return result.configOptions;
        }
        if (!input.lifetime.aborted) {
          const text = '没能把 Codex 切到只读模式，它可能会直接运行本机命令。';
          console.warn(text);
          input.onWarn(text);
        }
        return input.options;
      })
  );
}

/** 握手成功后自动按本机缓存恢复上次选中的模型与思考深度；过期选项静默跳过。 */
async function restoreCachedSessionConfigs(input: {
  connection: ClientConnection;
  sessionId: string;
  cached: readonly SessionConfigItem[] | undefined;
  initialOptions: SessionConfigOption[];
  isCodex: boolean;
  lifetime: AbortSignal;
  ensureCodexReadOnly: (
    options: SessionConfigOption[],
  ) => SessionConfigOption[] | Promise<SessionConfigOption[]>;
}): Promise<SessionConfigOption[]> {
  const { connection, sessionId, cached, isCodex, lifetime, ensureCodexReadOnly } = input;
  let currentOptions = input.initialOptions;
  if (!cached?.length || !currentOptions.length) return currentOptions;
  const timeout = {
    cancellationSignal: AbortSignal.timeout(HANDSHAKE_TIMEOUT_MS),
    stopWaitingOnCancel: true as const,
  };
  for (const prev of cached) {
    if (isCodex && prev.id === 'mode') continue;
    const live = currentOptions.find((o) => o.id === prev.id);
    if (
      !live ||
      String(live.currentValue) === prev.value ||
      !isOptionValueAllowed(live, prev.value)
    )
      continue;
    try {
      const res = await connection.agent.request(
        'session/set_config_option',
        live.type === 'boolean'
          ? { sessionId, configId: live.id, type: 'boolean', value: prev.value === 'true' }
          : { sessionId, configId: live.id, value: prev.value },
        timeout,
      );
      lifetime.throwIfAborted();
      currentOptions = await ensureCodexReadOnly(res.configOptions);
      lifetime.throwIfAborted();
    } catch {
      // 适配器拒绝旧缓存值时保留其当前默认值，不影响正常连接。
    }
  }
  return currentOptions;
}

export interface ConnectSessionDeps {
  readonly host: AcpHostOptions;
  readonly lifetime: AbortSignal;
  readonly callTool: (name: VideoToolName, input: unknown, signal: AbortSignal) => Promise<unknown>;
  readonly turnSignal: () => AbortSignal | undefined;
  readonly connectStream: Parameters<typeof launchConnectedAgent>[0]['connectStream'];
  readonly currentDraftOptions: () => SessionConfigOption[];
  readonly onResolvedAgent: (spec: PreferredAgent) => void;
  readonly onBridgeCreated: (bridge: ToolBridgeServer, listening: Promise<void>) => void;
  readonly onProcessLaunched: (
    child: ReturnType<typeof launchAgent>,
    connection: ClientConnection,
  ) => void;
  readonly onLaunchSetup: (isCodex: boolean) => void;
  readonly onReplayChange: (flag: boolean) => void;
  readonly onLoadFallback: () => void;
  readonly onSessionNegotiated: (info: NegotiatedSession) => void;
  readonly ensureCodexReadOnly: (
    options: SessionConfigOption[],
  ) => SessionConfigOption[] | Promise<SessionConfigOption[]>;
  readonly onConfigsReady: (options: SessionConfigOption[]) => void;
  readonly onUnexpectedClose: () => void;
}

/** 串联解析通道、启动工具桥与子进程、完成 ACP 握手并恢复缓存配置。 */
export async function establishAcpSession(deps: ConnectSessionDeps): Promise<{
  sessionId: string;
  agentId: string;
}> {
  const { host, lifetime } = deps;
  const dirs = await agentSearchDirs();
  lifetime.throwIfAborted();
  const agent = resolveAgent(host.preferredAgent, dirs, host.agentResolution);
  deps.onResolvedAgent(agent.spec);
  const launched = await launchConnectedAgent({
    host,
    agent,
    dirs,
    lifetime,
    callTool: deps.callTool,
    turnSignal: deps.turnSignal,
    connectStream: deps.connectStream,
    onBridgeCreated: deps.onBridgeCreated,
    onProcessLaunched: deps.onProcessLaunched,
    onUnexpectedClose: deps.onUnexpectedClose,
  });
  deps.onLaunchSetup(launched.setup.isCodex);
  const negotiated = await negotiateAcpSession({
    host,
    connection: launched.connection,
    agent,
    cwd: launched.setup.cwd,
    mcp: launched.mcp,
    isPi: launched.setup.isPi,
    lifetime,
    onReplayChange: deps.onReplayChange,
    onLoadFallback: deps.onLoadFallback,
  });
  deps.onSessionNegotiated(negotiated);
  host.log.saveSession(negotiated.sessionId, agentCacheKey(agent.spec), agent.id);
  // 必须在切只读模式前读取待恢复缓存：Codex 切换模式回包前会推送默认模型通知并刷新缓存。
  const cached = host.cachedConfigs?.(agent.spec);
  const baseOptions = launched.setup.isCodex
    ? await deps.ensureCodexReadOnly(
        negotiated.currentOptions.length ? negotiated.currentOptions : deps.currentDraftOptions(),
      )
    : negotiated.currentOptions;
  lifetime.throwIfAborted();
  const currentOptions = await restoreCachedSessionConfigs({
    connection: launched.connection,
    sessionId: negotiated.sessionId,
    cached,
    initialOptions: baseOptions,
    isCodex: launched.setup.isCodex,
    lifetime,
    ensureCodexReadOnly: deps.ensureCodexReadOnly,
  });
  deps.onConfigsReady(currentOptions);
  return { sessionId: negotiated.sessionId, agentId: agent.id };
}

export function isKnownSessionConfigChoice(
  configOptions: readonly SessionConfigItem[],
  id: string,
  value: string,
): boolean {
  return Boolean(configOptions.find((o) => o.id === id)?.options.some((o) => o.id === value));
}

/** 向活跃连接提交单项会话配置变更，并返回最新归一化前的协议配置表。 */
export async function applySessionConfigOption(input: {
  connection: ClientConnection;
  sessionId: string;
  option: SessionConfigOption;
  value: string;
}): Promise<SessionConfigOption[]> {
  const args = { sessionId: input.sessionId, configId: input.option.id };
  const response = await input.connection.agent.request(
    'session/set_config_option',
    input.option.type === 'boolean'
      ? { ...args, type: 'boolean', value: input.value === 'true' }
      : { ...args, value: input.value },
  );
  return response.configOptions;
}
