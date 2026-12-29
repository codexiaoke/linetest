import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import {
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
  type ClientConnection,
  type ContentBlock,
  type McpServerStdio,
  type RequestPermissionRequest,
  type SessionConfigOption,
  type SessionNotification,
} from '@agentclientprotocol/sdk';
import {
  SUBAGENT_READ_ONLY_VIDEO_TOOLS,
  type PreferredAgent,
  type SubagentReadOnlyVideoToolName,
  type VideoToolName,
} from '@linetest/contracts';
import { buildMcpServerConfig, preparePiSession } from '../acp/acp-launch-setup.js';
import { authenticateAcpIfNeeded } from '../acp/agent-catalog-probe.js';
import { stripToolOutputImages, toToolCallPatch } from '../acp/acp-stream-utils.js';
import { isCodexAgent } from '../acp/agent-channel-catalog.js';
import {
  agentSearchDirs,
  launchAgent,
  resolveAgent,
  resolveClaudeCli,
  resolveCodexCli,
  terminateAgent,
  type AgentResolutionOptions,
  type ResolvedAgentProcess,
} from '../acp/agent-process.js';
import { ToolBridgeServer } from '../acp/tool-bridge-server.js';
import {
  prepareSubagentMessage,
  type SubagentReadOnlyExecutor,
  type SubagentRunInput,
  type SubagentRunResult,
} from './subagent-input.js';
import { prepareCodexSubagentConfig } from './subagent-codex.js';
import {
  SubagentActivityTracker,
  assertSubagentReadOnlyCall,
  buildSubagentSystemPrompt,
  decideSubagentPermission,
  isUnsafeSubagentToolCall,
  subagentToolProgressLabel,
} from './subagent-tools.js';

export interface AcpSubagentOptions {
  readonly target: PreferredAgent;
  readonly model?: string | undefined;
  readonly resolution: AgentResolutionOptions;
  readonly bridgeEntry?: string | undefined;
  readonly executor: SubagentReadOnlyExecutor;
}

function buildChildEnv(
  agent: ResolvedAgentProcess,
  cwd: string,
  dirs: string[],
  mcp: McpServerStdio,
): { env: NodeJS.ProcessEnv; isPi: boolean; isCodex: boolean } {
  const fileBase = basename(agent.file);
  const isPi = agent.id === 'pi' || /^pi-acp(?:\.(?:exe|cmd|[cm]?js))?$/iu.test(fileBase);
  const isCodex = isCodexAgent(agent.id, agent.file);
  const isClaude =
    agent.id === 'claude' || /^claude-agent-acp(?:\.(?:exe|cmd|[cm]?js))?$/iu.test(fileBase);
  if (isPi) {
    return {
      env: preparePiSession(cwd, dirs, mcp, { coreToolNames: SUBAGENT_READ_ONLY_VIDEO_TOOLS }),
      isPi,
      isCodex,
    };
  }
  const codexCli =
    isCodex && !process.env.CODEX_PATH ? resolveCodexCli(dirs, dirname(agent.file)) : undefined;
  const claudeCli =
    isClaude && !process.env.CLAUDE_CODE_EXECUTABLE
      ? resolveClaudeCli(dirs, dirname(agent.file))
      : undefined;
  if (isCodex) {
    const codexConfig = prepareCodexSubagentConfig(cwd, {
      codexHome: process.env.CODEX_HOME,
      inheritedConfig: process.env.CODEX_CONFIG,
    });
    return {
      env: { ...(codexCli ? { CODEX_PATH: codexCli } : {}), CODEX_CONFIG: codexConfig },
      isPi,
      isCodex,
    };
  }
  const env: NodeJS.ProcessEnv = claudeCli ? { CLAUDE_CODE_EXECUTABLE: claudeCli } : {};
  return { env, isPi, isCodex };
}

function applyChildUpdate(
  update: SessionNotification['update'],
  tracker: SubagentActivityTracker,
  input: SubagentRunInput,
  reportedCalls: Map<string, RequestPermissionRequest['toolCall']>,
) {
  if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
    tracker.appendText(update.content.text);
    input.onProgress(tracker.snapshot());
    return;
  }
  if (update.sessionUpdate === 'agent_thought_chunk' && update.content.type === 'text') {
    tracker.appendThought(update.content.text);
    input.onProgress(tracker.snapshot());
    return;
  }
  if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
    if (update.status === 'completed' || update.status === 'failed') {
      reportedCalls.delete(update.toolCallId);
    } else if (update.sessionUpdate === 'tool_call' || isUnsafeSubagentToolCall(update)) {
      reportedCalls.set(update.toolCallId, update);
    }
    const patch = toToolCallPatch(update, input.clean);
    const label = subagentToolProgressLabel(update.title ?? patch.name ?? 'tool', update.rawInput);
    tracker.upsertTool(patch, label);
    input.onProgress(tracker.snapshot());
  }
}

async function configureAcpChildSession(input: {
  connection: ClientConnection;
  sessionId: string;
  options: SessionConfigOption[];
  isCodex: boolean;
  model?: string | undefined;
  callOpts: { cancellationSignal: AbortSignal; stopWaitingOnCancel: true };
}) {
  let options = input.options;
  const { connection, sessionId, isCodex, model, callOpts } = input;
  if (isCodex) {
    const isReadonly = () =>
      options.some((opt) => opt.id === 'mode' && opt.currentValue === 'read-only');
    if (!isReadonly()) {
      options = (
        await connection.agent.request(
          'session/set_config_option',
          { sessionId, configId: 'mode', value: 'read-only' },
          callOpts,
        )
      ).configOptions;
      if (!isReadonly()) throw new Error('无法确认只读模式');
    }
  }
  if (!model) return;
  const modelOption = options.find((opt) => opt.id === 'model' && opt.type !== 'boolean');
  if (!modelOption || modelOption.type === 'boolean') return;
  const choices = modelOption.options.flatMap((group) =>
    'group' in group ? group.options : [group],
  );
  const matched = choices.find(
    (choice) =>
      choice.value === model ||
      choice.value.toLowerCase() === model.toLowerCase() ||
      choice.name.toLowerCase() === model.toLowerCase(),
  );
  if (!matched || String(modelOption.currentValue) === matched.value) return;
  await connection.agent.request(
    'session/set_config_option',
    { sessionId, configId: 'model', value: matched.value },
    callOpts,
  );
}

async function executeAcpChildTurn(params: {
  connection: ClientConnection;
  agent: ReturnType<typeof resolveAgent>;
  cwd: string;
  mcp: McpServerStdio;
  isCodex: boolean;
  model?: string | undefined;
  input: SubagentRunInput;
  executor: SubagentReadOnlyExecutor;
  tracker: SubagentActivityTracker;
  setActive: (info: { sessionId: string; supportsImages: boolean }) => void;
}) {
  const { connection, agent, cwd, mcp, isCodex, model, input, setActive } = params;
  const { signal, role } = input;
  const handshakeSignal = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  const handshakeOpts = { cancellationSignal: handshakeSignal, stopWaitingOnCancel: true as const };
  const init = await connection.agent.request(
    'initialize',
    {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { session: { configOptions: { boolean: {} } } },
    },
    handshakeOpts,
  );
  if (init.protocolVersion !== PROTOCOL_VERSION) throw new Error('ACP 协议版本不兼容');
  await authenticateAcpIfNeeded(connection, agent, init, handshakeOpts);
  const supportsImages = init.agentCapabilities?.promptCapabilities?.image ?? false;
  const session = await connection.agent.request(
    'session/new',
    { cwd, mcpServers: [mcp] },
    handshakeOpts,
  );
  await configureAcpChildSession({
    connection,
    sessionId: session.sessionId,
    options: session.configOptions ?? [],
    isCodex,
    model,
    callOpts: handshakeOpts,
  });
  signal.throwIfAborted();
  setActive({ sessionId: session.sessionId, supportsImages });
  const message = await prepareSubagentMessage(
    input,
    supportsImages,
    params.executor,
    params.tracker,
  );
  signal.throwIfAborted();
  const promptText =
    buildSubagentSystemPrompt(role, supportsImages, input.reviewSkill) +
    '\n\n【主导演委派任务】\n' +
    message.text;
  const prompt: ContentBlock[] = [{ type: 'text', text: promptText }, ...message.images];
  const response = await connection.agent.request(
    'session/prompt',
    {
      sessionId: session.sessionId,
      prompt,
    },
    { cancellationSignal: signal, stopWaitingOnCancel: true },
  );
  if (response.stopReason !== 'end_turn') throw new Error('子智能体任务未正常完成');
}

/** 在隔离目录拉起外部 ACP 子智能体并挂接只读作品工具桥，拒绝一切写权限请求。 */
export async function runAcpSubagent(
  input: SubagentRunInput,
  opts: AcpSubagentOptions,
): Promise<SubagentRunResult> {
  const { signal, clean } = input;
  signal.throwIfAborted();
  const dirs = await agentSearchDirs();
  signal.throwIfAborted();
  const agent = resolveAgent(opts.target, dirs, opts.resolution);
  const cwd = mkdtempSync(join(tmpdir(), 'linetest-subagent-'));
  const tracker = new SubagentActivityTracker(clean, input.recheck?.observe);
  const reportedCalls = new Map<string, RequestPermissionRequest['toolCall']>();
  let supportsImages = false;
  let activeSessionId: string | undefined;
  const bridge = new ToolBridgeServer(
    async (name: VideoToolName, rawInput: unknown, toolSignal: AbortSignal) => {
      assertSubagentReadOnlyCall(name, rawInput, false);
      const readName = name as SubagentReadOnlyVideoToolName;
      const result = await opts.executor.callVideoTool(readName, rawInput, toolSignal);
      const value = supportsImages ? result : stripToolOutputImages(readName, result);
      tracker.observePreview(readName, value);
      return value;
    },
    [],
    () => signal,
    { allowedTools: SUBAGENT_READ_ONLY_VIDEO_TOOLS, readOnly: true },
  );
  let child: ReturnType<typeof launchAgent> | undefined;
  let connection: ClientConnection | undefined;
  try {
    await bridge.listen();
    signal.throwIfAborted();
    const mcp = buildMcpServerConfig({ bridgeEntry: opts.bridgeEntry }, bridge);
    const { env, isCodex } = buildChildEnv(agent, cwd, dirs, mcp);
    child = launchAgent(cwd, agent, dirs, env);
    child.stderr.resume();
    child.on('error', (error) => connection?.close(error));
    const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout));
    connection = client()
      .onRequest('session/request_permission', async ({ params }) =>
        decideSubagentPermission(
          params,
          activeSessionId,
          reportedCalls.get(params.toolCall.toolCallId),
        ),
      )
      .onNotification('session/update', ({ params }) => {
        if (params.sessionId === activeSessionId) {
          applyChildUpdate(params.update, tracker, input, reportedCalls);
        }
      })
      .connect(stream);
    await executeAcpChildTurn({
      connection,
      agent,
      cwd,
      mcp,
      isCodex,
      model: opts.model,
      input,
      executor: opts.executor,
      tracker,
      setActive: (info) => {
        activeSessionId = info.sessionId;
        supportsImages = info.supportsImages;
      },
    });
    return tracker.result(input.role);
  } finally {
    connection?.close();
    if (child) await terminateAgent(child).catch(() => {});
    await bridge.close().catch(() => {});
    rmSync(cwd, { recursive: true, force: true });
  }
}
