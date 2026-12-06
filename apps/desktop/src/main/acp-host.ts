import { readFileSync, existsSync, unlinkSync } from 'node:fs';
import { basename, dirname, relative, sep } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
  type ClientConnection,
  type ContentBlock,
  type NewSessionRequest,
  type RequestPermissionRequest,
  type SessionConfigOption,
} from '@agentclientprotocol/sdk';
import {
  type AppConfig,
  type CanvasSelectionContext,
  type VideoToolName,
} from '@linetest/contracts';
import { AcpPolicy } from './acp-policy.js';
import { AcpInteractions } from './acp-interactions.js';
import { SessionLog } from './session-log.js';
import { ToolBridgeServer } from './tool-bridge-server.js';
import { createFileAtomic } from './atomic-fs.js';
import {
  agentSearchDirs,
  resolveAgent,
  resolveCodexCli,
  launchAgent,
  terminateAgent,
} from './agent-process.js';
import { preparePiSession } from './pi-session.js';

/** 展开 ACP JSON-RPC RequestError 中的服务端详情，避免界面仅显示笼统的 Internal error。 */
function formatAcpError(error: unknown, fallback: string): Error {
  if (!(error instanceof Error)) return new Error(fallback);
  if ('data' in error && error.data !== undefined && error.data !== null) {
    const detail = typeof error.data === 'string' ? error.data : JSON.stringify(error.data);
    if (detail && !error.message.includes(detail)) return new Error(`${error.message}: ${detail}`);
  }
  return error;
}

interface HostOptions {
  directory: string;
  preferredAgent: AppConfig['preferredAgent'];
  log: SessionLog;
  policy: AcpPolicy;
  bridgeEntry?: string;
  tool: (name: VideoToolName, input: unknown, signal: AbortSignal) => Promise<unknown>;
  staged: (path: string, selection: CanvasSelectionContext | undefined) => void;
}
/** 单个作品会话的生命周期。首次提示才启动；关闭及握手失败共用回收路径，挂起的人工确认随连接取消。 */
export class AcpHostManager {
  readonly interactions: AcpInteractions;
  private readonly lifetime = new AbortController();
  private bridge?: ToolBridgeServer;
  private listening?: Promise<void>;
  private child?: Awaited<ReturnType<typeof launchAgent>>;
  private connection?: ClientConnection;
  private sessionId?: string;
  private images = false;
  private options: SessionConfigOption[] = [];
  private starting?: Promise<void>;
  private closing?: Promise<void>;
  private prompting = false;
  private selection: CanvasSelectionContext | undefined;
  private readonly nativeWrites = new Map<string, string[]>();
  constructor(private readonly host: HostOptions) {
    this.interactions = new AcpInteractions(host.log);
  }
  private assertSession(id: string) {
    if (this.lifetime.signal.aborted || !this.sessionId || this.sessionId !== id)
      throw new Error('ACP 会话已失效');
  }
  private configs(options: SessionConfigOption[]) {
    this.options = options;
    this.host.log.configure(
      options.map((option) => {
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
      }),
    );
  }
  private permission(req: RequestPermissionRequest, signal: AbortSignal) {
    this.assertSession(req.sessionId);
    const { decision, staging } = this.host.policy.permission(req.toolCall);
    if (staging.length && req.options.some((option) => option.kind === 'allow_once'))
      this.nativeWrites.set(req.toolCall.toolCallId, staging);
    if (decision === 'ask') return this.interactions.permission(req, signal);
    const option = req.options.find(
      (o) => o.kind === (decision === 'allow' ? 'allow_once' : 'reject_once'),
    );
    return {
      outcome: option
        ? { outcome: 'selected' as const, optionId: option.optionId }
        : { outcome: 'cancelled' as const },
    };
  }
  private stage(path: string) {
    const target = this.host.policy.file('write', path);
    this.host.staged(relative(this.host.directory, target).split(sep).join('/'), this.selection);
  }
  private finishNative(id: string) {
    const paths = this.nativeWrites.get(id) ?? [];
    this.nativeWrites.delete(id);
    for (const path of paths) if (existsSync(path)) this.stage(path);
  }
  private handlers() {
    return client()
      .onRequest('session/request_permission', ({ params, signal }) =>
        this.permission(params, signal),
      )
      .onRequest('elicitation/create', ({ params, signal }) => {
        if ('sessionId' in params && typeof params.sessionId === 'string')
          this.assertSession(params.sessionId);
        this.lifetime.signal.throwIfAborted();
        return this.interactions.clarify(params, signal);
      })
      .onRequest('fs/read_text_file', ({ params }) => {
        this.assertSession(params.sessionId);
        const content = readFileSync(this.host.policy.file('read', params.path), 'utf8');
        if (params.line == null && params.limit == null) return { content };
        const start = (params.line ?? 1) - 1;
        return {
          content: content
            .split('\n')
            .slice(start, params.limit == null ? undefined : start + params.limit)
            .join('\n'),
        };
      })
      .onRequest('fs/write_text_file', ({ params }) => {
        this.assertSession(params.sessionId);
        const file = this.host.policy.file('write', params.path);
        if (existsSync(file)) throw new Error('候选文件已存在，请使用新名称');
        createFileAtomic(file, params.content);
        try {
          this.stage(file);
        } catch (e) {
          unlinkSync(file);
          throw e;
        }
        for (const [id, paths] of this.nativeWrites)
          this.nativeWrites.set(
            id,
            paths.filter((p) => p !== file),
          );
        return {};
      })
      .onNotification('session/update', ({ params }) => {
        this.assertSession(params.sessionId);
        const u = params.update;
        if (
          (u.sessionUpdate === 'agent_message_chunk' ||
            u.sessionUpdate === 'agent_thought_chunk') &&
          u.content.type === 'text'
        )
          this.host.log.chunk(
            u.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thought',
            u.content.text,
          );
        if (u.sessionUpdate === 'config_option_update') this.configs(u.configOptions);
        if (u.sessionUpdate === 'tool_call_update' && u.status === 'completed')
          this.finishNative(u.toolCallId);
      });
  }
  private async connect() {
    const { host } = this;
    host.log.connect({ status: 'connecting' });
    try {
      const dirs = await agentSearchDirs();
      this.lifetime.signal.throwIfAborted();
      const agent = resolveAgent(host.preferredAgent, dirs);
      this.bridge = new ToolBridgeServer(host.tool);
      await (this.listening = this.bridge.listen());
      this.lifetime.signal.throwIfAborted();
      const mcp = {
        name: 'linetest',
        command: process.execPath,
        args: [host.bridgeEntry ?? fileURLToPath(new URL('./acp-bridge.js', import.meta.url))],
        env: [
          { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
          { name: 'LINETEST_SOCKET', value: this.bridge.address },
          { name: 'LINETEST_TOKEN', value: this.bridge.token },
        ],
      };
      const isPi =
        agent.id === 'pi' || /^pi-acp(?:\.(?:exe|cmd|[cm]?js))?$/i.test(basename(agent.file));
      const isCodex =
        agent.id === 'codex' || /^codex-acp(?:\.(?:exe|cmd|[cm]?js))?$/i.test(basename(agent.file));
      const codexCli =
        isCodex && !process.env.CODEX_PATH ? resolveCodexCli(dirs, dirname(agent.file)) : undefined;
      const cwd = isPi ? this.bridge.directory : host.directory;
      const env = isPi
        ? preparePiSession(cwd, dirs, mcp)
        : codexCli
          ? { CODEX_PATH: codexCli }
          : {};
      const child = launchAgent(cwd, agent, dirs, env);
      this.child = child;
      child.stderr.resume();
      child.on('error', (error) => this.connection?.close(error));
      const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout));
      const connection = this.handlers().connect(stream);
      this.connection = connection;
      void connection.closed
        .then(() => {
          if (!this.lifetime.signal.aborted) return this.close(new Error('智能体连接已断开'));
        })
        .catch((e) => console.error(e));
      const timeout = {
        cancellationSignal: AbortSignal.timeout(30_000),
        stopWaitingOnCancel: true,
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
      this.images = init.agentCapabilities?.promptCapabilities?.image ?? false;
      const sessionRequest: NewSessionRequest = { cwd, mcpServers: [mcp] };
      const session = await connection.agent.request('session/new', sessionRequest, timeout);
      this.lifetime.signal.throwIfAborted();
      this.sessionId = session.sessionId;
      this.configs(session.configOptions ?? []);
      host.log.connect({ status: 'ready', sessionId: session.sessionId, agentId: agent.id });
    } catch (e) {
      const err = formatAcpError(e, 'ACP 握手失败');
      await this.close(err);
      throw err;
    }
  }
  async prompt(text: string, selection?: CanvasSelectionContext) {
    this.lifetime.signal.throwIfAborted();
    if (this.prompting) throw new Error('请等待当前回合结束');
    this.prompting = true;
    this.selection = selection;
    try {
      await (this.starting ??= this.connect());
      const sessionId = this.sessionId,
        connection = this.connection;
      if (!connection || !sessionId) throw new Error('ACP 尚未连接');
      const prompt: ContentBlock[] = [{ type: 'text', text }];
      if (selection) {
        const { image, ...context } = selection;
        prompt.push({ type: 'text', text: JSON.stringify(context) });
        if (image) {
          if (!this.images) throw new Error('当前智能体不支持截图输入');
          prompt.push({ type: 'image', ...image });
        }
      }
      this.host.log.add('user', { kind: 'text', text });
      try {
        await connection.agent.request('session/prompt', { sessionId, prompt });
      } catch (e) {
        throw formatAcpError(e, '智能体请求失败');
      }
    } finally {
      try {
        if (!this.lifetime.signal.aborted)
          for (const id of this.nativeWrites.keys()) this.finishNative(id);
      } finally {
        this.prompting = false;
        this.selection = undefined;
      }
    }
  }
  async configure(id: string, value: string) {
    const option = this.options.find((o) => o.id === id);
    if (
      !this.connection ||
      !this.sessionId ||
      !option ||
      !this.host.log.state.configOptions
        .find((o) => o.id === id)
        ?.options.some((o) => o.id === value)
    )
      throw new Error('无效的会话配置');
    const args = { sessionId: this.sessionId, configId: id };
    const response = await this.connection.agent.request(
      'session/set_config_option',
      option.type === 'boolean'
        ? { ...args, type: 'boolean', value: value === 'true' }
        : { ...args, value },
    );
    this.lifetime.signal.throwIfAborted();
    this.configs(response.configOptions);
  }
  respondPermission(id: string, option: string | null) {
    this.interactions.respondPermission(id, option);
  }
  close(failure?: Error): Promise<void> {
    return (this.closing ??= this.shutdown(failure));
  }
  private async shutdown(failure?: Error) {
    this.lifetime.abort();
    try {
      this.interactions.close();
    } finally {
      this.connection?.close();
      // 切换可能发生在套接字监听尚未完成时；等绑定结算后再释放同一私有目录。
      await this.listening?.catch(() => {});
      try {
        if (this.child) await terminateAgent(this.child);
      } finally {
        await this.bridge?.close();
      }
      for (const id of this.nativeWrites.keys()) this.finishNative(id);
    }
    this.host.log.configure([]);
    this.host.log.connect(
      failure ? { status: 'failed', message: failure.message } : { status: 'disconnected' },
    );
  }
}
