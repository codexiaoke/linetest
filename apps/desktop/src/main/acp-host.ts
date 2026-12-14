import { readFileSync, existsSync, unlinkSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
  type ClientConnection,
  type ContentBlock,
  type NewSessionRequest,
  type PlanEntry,
  type RequestPermissionRequest,
  type SessionConfigOption,
  type ToolCallContent,
  type ToolCallLocation,
} from '@agentclientprotocol/sdk';
import {
  agentCacheKey,
  IMAGE_INPUT_NOTICE,
  VideoToolSchemas,
  type AcpAvailableCommand,
  type AgentPermissionMode,
  type AppConfig,
  type BuiltinDirectorConfig,
  type CanvasSelectionContext,
  type ChatAttachmentTag,
  type ChatSkillTag,
  type PlanItem,
  type PreferredAgent,
  type PromptAttachment,
  type PromptReference,
  type VoiceNoteTarget,
  type SessionConfigItem,
  type ToolCallItem,
  type VideoToolName,
} from '@linetest/contracts';
import type { AgentToolDefinition } from '@linetest/plugin-sdk';
import { resolveTurnReferences, type ReferenceSource } from './prompt-references.js';
import { AcpPolicy } from './acp-policy.js';
import { AcpInteractions } from './acp-interactions.js';
import { SessionLog, type ToolCallPatch } from './session-log.js';
import { ToolBridgeServer } from './tool-bridge-server.js';
import { createFileAtomic } from './atomic-fs.js';
import {
  agentSearchDirs,
  electronNodeExecutable,
  resolveAgent,
  resolveClaudeCli,
  resolveCodexCli,
  launchAgent,
  terminateAgent,
  type AgentResolutionOptions,
} from './agent-process.js';
import { preparePiSession } from './pi-session.js';
import { builtinModel, type BuiltinCatalog } from './builtin-provider-catalog.js';
import { builtinFiles } from './builtin-director.js';
import { redactBuiltinText } from './builtin-director-redaction.js';
import { normalizeSessionConfigs } from './agent-catalog-probe.js';
import { isCodexAgent } from './agent-channel-catalog.js';
import { builtInDirectorSkills, type DirectorSkillsLoader } from './skills-loader.js';

const LINETEST_MCP_SERVER = 'linetest';
const mcpToolSchema = z.object({ server: z.string(), tool: z.string() });

/** 展开 ACP JSON-RPC RequestError 中的服务端详情，避免界面仅显示笼统的 Internal error。 */
function formatAcpError(error: unknown, fallback: string): Error {
  if (!(error instanceof Error)) return new Error(fallback);
  if ('data' in error && error.data !== undefined && error.data !== null) {
    const detail = typeof error.data === 'string' ? error.data : JSON.stringify(error.data);
    if (detail && !error.message.includes(detail)) return new Error(`${error.message}: ${detail}`);
  }
  return error;
}

function normalizeToolStatus(raw: unknown): ToolCallItem['status'] | undefined {
  switch (raw) {
    case 'pending':
      return 'pending';
    case 'in_progress':
    case 'inProgress':
      return 'in_progress';
    case 'completed':
      return 'completed';
    case 'failed':
    case 'cancelled':
      return 'failed';
    default:
      return undefined;
  }
}

function serializeToolValue(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }
  try {
    // 过滤工具返回对象中的大体积 Base64 图像/音频字段，防止界面日志被截断为无效乱码。
    const json = JSON.stringify(
      value,
      function (key, item: unknown) {
        if (
          key === 'data' &&
          typeof item === 'string' &&
          item.length > 512 &&
          this &&
          typeof this === 'object' &&
          'mimeType' in this &&
          typeof (this as { mimeType?: unknown }).mimeType === 'string' &&
          /^(image|audio)\//i.test((this as { mimeType: string }).mimeType)
        ) {
          return `[已省略 ${(this as { mimeType: string }).mimeType} 图像/音频数据，约 ${Math.round((item.length * 3) / 4 / 1024)} KB]`;
        }
        return item;
      },
      2,
    );
    return json && json !== '{}' && json !== '[]' ? json : undefined;
  } catch {
    return undefined;
  }
}

function extractToolContentText(
  content: readonly ToolCallContent[] | null | undefined,
  rawOutput: unknown,
): string | undefined {
  const chunks: string[] = [];
  if (content) {
    for (const entry of content) {
      if (entry.type === 'content' && entry.content.type === 'text') {
        const text = entry.content.text.trim();
        if (text) chunks.push(text);
      } else if (entry.type === 'diff' && 'path' in entry && typeof entry.path === 'string') {
        chunks.push(`修改文件：${entry.path}`);
      }
    }
  }
  if (chunks.length > 0) return chunks.join('\n');
  return serializeToolValue(rawOutput);
}

function extractToolLocations(
  locations: readonly ToolCallLocation[] | null | undefined,
  rawInput: unknown,
): string[] | undefined {
  const paths = new Set<string>();
  if (locations) {
    for (const loc of locations) {
      const p = loc.path.trim();
      if (p) paths.add(p);
    }
  }
  if (rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)) {
    const rec = rawInput as Record<string, unknown>;
    for (const key of ['path', 'filePath', 'file_path']) {
      const v = rec[key];
      if (typeof v === 'string' && v.trim()) paths.add(v.trim());
    }
  }
  return paths.size > 0 ? [...paths] : undefined;
}

function toToolCallPatch(
  update: {
    toolCallId: string;
    title?: string | null | undefined;
    name?: string | null | undefined;
    kind?: string | null | undefined;
    status?: string | null | undefined;
    rawInput?: unknown;
    rawOutput?: unknown;
    content?: readonly ToolCallContent[] | null | undefined;
    locations?: readonly ToolCallLocation[] | null | undefined;
  },
  key?: string,
): ToolCallPatch {
  const title =
    typeof update.title === 'string' && update.title.trim() ? update.title.trim() : undefined;
  const name =
    typeof update.name === 'string' && update.name.trim() ? update.name.trim() : undefined;
  const toolKind =
    typeof update.kind === 'string' && update.kind.trim() ? update.kind.trim() : undefined;
  const status = normalizeToolStatus(update.status);
  const inputText = serializeToolValue(update.rawInput);
  const outputText = extractToolContentText(update.content, update.rawOutput);
  const locations = extractToolLocations(update.locations, update.rawInput);
  return {
    toolCallId: redactBuiltinText(update.toolCallId, key),
    ...(title ? { title: redactBuiltinText(title, key) } : {}),
    ...(name ? { name: redactBuiltinText(name, key) } : {}),
    ...(toolKind ? { toolKind: redactBuiltinText(toolKind, key) } : {}),
    ...(status ? { status } : {}),
    ...(inputText ? { inputText: redactBuiltinText(inputText, key) } : {}),
    ...(outputText ? { outputText: redactBuiltinText(outputText, key) } : {}),
    ...(locations ? { locations: locations.map((path) => redactBuiltinText(path, key)) } : {}),
  };
}

function normalizePlanEntries(entries: readonly PlanEntry[], key?: string): PlanItem['entries'] {
  const out: PlanItem['entries'] = [];
  for (const entry of entries) {
    const content = entry.content.trim();
    if (!content) continue;
    const status: PlanItem['entries'][number]['status'] =
      entry.status === 'completed'
        ? 'completed'
        : entry.status === 'in_progress'
          ? 'in_progress'
          : 'pending';
    out.push({ content: redactBuiltinText(content, key), status });
  }
  return out;
}

interface HostOptions {
  directory: string;
  preferredAgent: AppConfig['preferredAgent'];
  /** 可选覆盖内置与私有托管适配器查找目录（便于按配置目录隔离测试）。 */
  agentResolution?: AgentResolutionOptions;
  builtinDirector?: BuiltinDirectorConfig;
  configDir?: string;
  builtinDisclosureAccepted?: () => boolean;
  permissionMode?: () => AgentPermissionMode;
  redactSecrets?: (text: string) => string;
  log: SessionLog;
  referenceSource: () => ReferenceSource;
  policy: AcpPolicy;
  bridgeEntry?: string;
  cachedConfigs?: (agent: PreferredAgent) => readonly SessionConfigItem[] | undefined;
  onConfigs?: (agent: PreferredAgent, options: SessionConfigItem[]) => void;
  pluginTools?: () => readonly AgentToolDefinition[];
  /** 提供内置会话系统提示、外部会话首轮说明与权限提示。 */
  skills?: Pick<DirectorSkillsLoader, 'prompt'> &
    Partial<Pick<DirectorSkillsLoader, 'readSkill' | 'getState'>>;
  tool: (name: VideoToolName, input: unknown, signal: AbortSignal) => Promise<unknown>;
  staged: (path: string, selection: CanvasSelectionContext | undefined) => void;
}
function normalizeAvailableCommands(
  raw: readonly { name: string; description?: string; input?: { hint?: string } | null }[],
): AcpAvailableCommand[] {
  const seen = new Set<string>();
  const out: AcpAvailableCommand[] = [];
  for (const item of raw) {
    const name = item.name?.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const hint = item.input?.hint?.trim();
    out.push({
      name,
      description: item.description?.trim() ?? '',
      ...(hint ? { inputHint: hint } : {}),
    });
  }
  return out;
}

/** 单个作品会话的生命周期。支持后台预热连接、单回合停止与会话恢复；关闭及握手失败共用回收路径。 */
export class AcpHostManager {
  readonly interactions: AcpInteractions;
  private readonly lifetime = new AbortController();
  /** 宿主主动释放（离开作品）时为 true；与智能体意外断开区分，进行中的回合按中断收尾而不报失败。 */
  private released = false;
  private bridge?: ToolBridgeServer;
  private listening?: Promise<void>;
  private child?: Awaited<ReturnType<typeof launchAgent>>;
  private connection?: ClientConnection;
  private sessionId?: string;
  private resolvedAgent?: PreferredAgent;
  private isCodex = false;
  private readonly codexMcpCalls = new Map<string, z.infer<typeof mcpToolSchema>>();
  private readonly codexPluginTools = new Set<string>();
  private codexModeRequest: Promise<SessionConfigOption[]> | undefined;
  private images = false;
  private builtinCatalog?: BuiltinCatalog;
  private options: SessionConfigOption[] = [];
  private availableCommands: AcpAvailableCommand[] = [];
  private starting?: Promise<void>;
  private closing?: Promise<void>;
  private prompting = false;
  private readonly userReplies: { text: string; references: PromptReference[] }[] = [];
  private acceptStreamUpdates = false;
  private replayingLoad = false;
  private primedGuide = false;
  private lastInformedPermissionMode?: AgentPermissionMode;
  private promptAbort: AbortController | undefined;
  private selection: CanvasSelectionContext | undefined;
  private readonly nativeWrites = new Map<string, string[]>();
  constructor(private readonly host: HostOptions) {
    this.interactions = new AcpInteractions(host.log, (value) => {
      const safe = redactBuiltinText(value, host.builtinDirector?.apiKey);
      return host.redactSecrets?.(safe) ?? safe;
    });
  }
  private assertSession(id: string) {
    if (this.lifetime.signal.aborted || !this.sessionId || this.sessionId !== id)
      throw new Error('ACP 会话已失效');
  }
  /** 内置通道仅放行当前已配置厂商的模型与思考深度，绝不透出跨厂商或订阅模型。 */
  private filterBuiltinConfigs(options: SessionConfigOption[]): SessionConfigOption[] {
    const cfg = this.host.builtinDirector;
    const allowedPrefix = cfg
      ? (cfg.provider === 'openai_compatible' ? 'linetest-openai_compatible' : cfg.provider) + '/'
      : undefined;
    const out: SessionConfigOption[] = [];
    for (const item of options) {
      if (item.id === 'thought_level') {
        out.push(item);
        continue;
      }
      if (item.id !== 'model' || item.type !== 'select' || !allowedPrefix) continue;
      const options = item.options
        .flatMap((entry) => ('group' in entry ? entry.options : [entry]))
        .filter((opt) => opt.value.startsWith(allowedPrefix))
        .map((opt) => ({
          ...opt,
          name: opt.name.startsWith(allowedPrefix)
            ? opt.name.slice(allowedPrefix.length)
            : opt.name,
        }));
      if (options.length > 0 && String(item.currentValue).startsWith(allowedPrefix)) {
        out.push({ ...item, options });
      }
    }
    return out;
  }
  /** Codex 的沙箱独立于修改卡审批档位。适配器会在设置回包前通知配置变化，避免递归设置。 */
  private ensureCodexReadOnly(options: SessionConfigOption[]) {
    const { connection, sessionId } = this;
    if (
      !this.isCodex ||
      !connection ||
      !sessionId ||
      !options.some((o) => o.id === 'mode' && o.currentValue !== 'read-only')
    )
      return options;
    if (this.codexModeRequest) return this.codexModeRequest;
    this.codexModeRequest = connection.agent
      .request(
        'session/set_config_option',
        { sessionId, configId: 'mode', value: 'read-only' },
        { cancellationSignal: AbortSignal.timeout(10_000), stopWaitingOnCancel: true },
      )
      // 适配器错误可能含凭据，连接仍可使用，只记录固定提示。
      .catch(() => undefined)
      .then((result) => {
        if (result?.configOptions.find((o) => o.id === 'mode')?.currentValue === 'read-only')
          return result.configOptions;
        if (!this.lifetime.signal.aborted) {
          const text = '没能把 Codex 切到只读模式，它可能会直接运行本机命令。';
          console.warn(text);
          this.host.log.add('system', { kind: 'text', text });
        }
        return options;
      })
      .finally(() => {
        this.codexModeRequest = undefined;
      });
    return this.codexModeRequest;
  }
  private configs(options: SessionConfigOption[]) {
    if (this.isCodex) options = options.filter((o) => o.id !== 'mode');
    this.options =
      this.resolvedAgent?.id === 'builtin' ? this.filterBuiltinConfigs(options) : options;
    const normalized = normalizeSessionConfigs(this.options);
    this.host.log.configure(normalized);
    if (this.resolvedAgent && normalized.length > 0)
      this.host.onConfigs?.(this.resolvedAgent, normalized);
  }
  /** Codex 审批可能只带调用 ID。只信任本轮结构化输入，显式输入与已记录的服务或工具冲突时不放行。 */
  private isLinetestTool(call: RequestPermissionRequest['toolCall']) {
    const recorded = this.codexMcpCalls.get(call.toolCallId);
    const input = call.rawInput == null ? recorded : mcpToolSchema.safeParse(call.rawInput).data;
    if (input?.server !== LINETEST_MCP_SERVER) return false;
    if (recorded && (recorded.server !== input.server || recorded.tool !== input.tool))
      return false;
    return Object.hasOwn(VideoToolSchemas, input.tool) || this.codexPluginTools.has(input.tool);
  }
  /** Codex 本机命令逐次确认：只给用户“允许这一次”和逐次拒绝，去掉会话级、前缀规则与网络白名单等记住授权的选项。 */
  private ask(req: RequestPermissionRequest, signal: AbortSignal) {
    if (!this.isCodex) return this.interactions.permission(req, signal);
    const options = req.options.filter((o) => o.kind === 'allow_once' || o.kind === 'reject_once');
    return this.interactions.permission({ ...req, options }, signal);
  }
  private permission(req: RequestPermissionRequest, signal: AbortSignal) {
    this.assertSession(req.sessionId);
    const { decision, staging } = this.host.policy.permission(req.toolCall, this.isCodex);
    if (decision === 'confirm') return this.ask(req, signal);
    if (staging.length && req.options.some((option) => option.kind === 'allow_once'))
      this.nativeWrites.set(req.toolCall.toolCallId, staging);
    // 宿主工具仍由工具桥校验并走修改卡流程，每次只准许本次调用，不让 Codex 记住授权。
    if (decision === 'ask' && this.isCodex && this.isLinetestTool(req.toolCall)) {
      const once =
        req.options.find(
          (o) =>
            o.kind === 'allow_once' &&
            o.optionId !== 'allow_session' &&
            o.optionId !== 'allow_always',
        ) ?? req.options.find((o) => o.optionId === 'allow_once');
      if (!once) return this.ask(req, signal);
      return { outcome: { outcome: 'selected' as const, optionId: once.optionId } };
    }
    const mode = this.host.permissionMode?.() ?? 'approval_required';
    // 越界与清单路径仍由 AcpPolicy 硬拒绝（deny）；仅在 auto / full_access 下自动放行可审批项（ask）。
    if (decision === 'ask') {
      if (mode === 'auto' || mode === 'full_access') {
        const allow = req.options.find((o) => o.kind === 'allow_once');
        if (allow) {
          return { outcome: { outcome: 'selected' as const, optionId: allow.optionId } };
        }
      }
      return this.ask(req, signal);
    }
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
      .onNotification('session/update', async ({ params }) => {
        const u = params.update;
        if (u.sessionUpdate === 'available_commands_update') {
          const commands = normalizeAvailableCommands(u.availableCommands);
          this.availableCommands = commands;
          if (this.sessionId && !this.lifetime.signal.aborted) {
            this.host.log.setAvailableCommands(commands);
          }
          return;
        }
        // 回放期间可能只有配置通知。握手收齐后统一锁定模式，避免提前覆盖待恢复的模型缓存。
        if (this.isCodex && !this.sessionId && u.sessionUpdate === 'config_option_update') {
          this.options = u.configOptions;
          return;
        }
        // session/load 回放阶段屏蔽历史消息与工具重放，仅同步最新会话配置选项。
        if (this.replayingLoad) {
          if (u.sessionUpdate === 'config_option_update') this.configs(u.configOptions);
          return;
        }
        this.assertSession(params.sessionId);
        if (u.sessionUpdate === 'config_option_update') {
          const options = await this.ensureCodexReadOnly(u.configOptions);
          if (!this.lifetime.signal.aborted) this.configs(options);
          return;
        }
        // 仅在活跃 session/prompt 执行期间接收消息、思考、工具与计划流；
        // 连接/预热/session/new 阶段屏蔽 pi-acp 等适配器发出的启动横幅（如 Skills/Extensions 列表），避免污染对话。
        if (!this.acceptStreamUpdates) return;
        const key = this.builtinKey();
        if (
          (u.sessionUpdate === 'agent_message_chunk' ||
            u.sessionUpdate === 'agent_thought_chunk') &&
          u.content.type === 'text'
        )
          this.host.log.chunk(
            u.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thought',
            u.content.text,
            key ? (text) => redactBuiltinText(text, key) : undefined,
          );
        if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
          // 仅状态更新不覆盖原输入；新调用或替换输入失去身份时清除旧关联。
          if (this.isCodex && (u.sessionUpdate === 'tool_call' || u.rawInput != null)) {
            const input = mcpToolSchema.safeParse(u.rawInput).data;
            if (input) this.codexMcpCalls.set(u.toolCallId, input);
            else this.codexMcpCalls.delete(u.toolCallId);
          }
          this.host.log.upsertToolCall(toToolCallPatch(u, key));
          if (u.sessionUpdate === 'tool_call_update' && u.status === 'completed')
            this.finishNative(u.toolCallId);
        }
        if (u.sessionUpdate === 'plan') {
          const entries = normalizePlanEntries(u.entries, key);
          if (entries.length > 0) this.host.log.setPlan(entries);
        }
      });
  }
  /** 会话中途可切模型。使用当前模型的随包能力标注，自定义接口只信任用户勾选。 */
  private canReceiveImages() {
    if (!this.images) return false;
    if (this.resolvedAgent?.id !== 'builtin') return true;
    const config = this.host.builtinDirector;
    if (!config) return false;
    const selected = this.options.find((item) => item.id === 'model')?.currentValue;
    if (typeof selected === 'string' && config.provider !== 'openai_compatible') {
      return (
        this.builtinCatalog?.providers
          .find((p) => p.id === config.provider)
          ?.models.some((m) => selected === config.provider + '/' + m.id && m.supportsImages) ??
        false
      );
    }
    return builtinModel(config, this.builtinCatalog).supportsImages;
  }

  /** 在发送给智能体之前去掉图片字节，保留原图尺寸、分析、时刻和排版问题。 */
  private async callTool(name: VideoToolName, input: unknown, signal: AbortSignal) {
    const result = await this.host.tool(name, input, signal);
    if ((name !== 'inspect_asset' && name !== 'preview') || this.canReceiveImages()) return result;
    if (name === 'inspect_asset') {
      const { image, contactSheet, sourceFrames, ...summary } =
        VideoToolSchemas.inspect_asset.output.parse(result);
      if (!image && !contactSheet && !sourceFrames) return result;
      const times = sourceFrames?.map(
        ({ requestedSec, ptsSec }) => `请求 ${requestedSec} 秒，实际 ${ptsSec} 秒`,
      );
      return {
        ...summary,
        message: [summary.message, IMAGE_INPUT_NOTICE, times?.join('。')].filter(Boolean).join(' '),
      };
    }
    if (name === 'preview') {
      const preview = VideoToolSchemas.preview.output.parse(result);
      if (!('frames' in preview)) return result;
      const { contactSheet, ...summary } = preview;
      if (!contactSheet && !preview.frames.some((f) => 'image' in f && f.image)) return result;
      return {
        ...summary,
        frames: preview.frames.map((frame) => {
          if (!('image' in frame)) return frame;
          return { frameIndex: frame.frameIndex, issues: frame.issues };
        }),
        imageNotice: IMAGE_INPUT_NOTICE,
      };
    }
    return result;
  }

  private async connect() {
    const { host } = this;
    host.log.connect({ status: 'connecting' });
    try {
      const builtin = host.preferredAgent?.id === 'builtin';
      const dirs = builtin ? [] : await agentSearchDirs();
      this.lifetime.signal.throwIfAborted();
      const agent = resolveAgent(host.preferredAgent, dirs, host.agentResolution);
      if (builtin && !host.builtinDirector?.apiKey)
        throw new Error('未配置模型 Key，请前往「设置 → AI 导演」');
      this.resolvedAgent = agent.spec;
      const pluginTools = host.pluginTools?.() ?? [];
      this.bridge = new ToolBridgeServer(
        this.callTool.bind(this),
        pluginTools,
        () => this.promptAbort?.signal,
      );
      await (this.listening = this.bridge.listen());
      this.lifetime.signal.throwIfAborted();
      const mcp = {
        name: LINETEST_MCP_SERVER,
        command: electronNodeExecutable(),
        args: [host.bridgeEntry ?? fileURLToPath(new URL('./acp-bridge.js', import.meta.url))],
        env: [
          { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
          { name: 'LINETEST_SOCKET', value: this.bridge.address },
          { name: 'LINETEST_TOKEN', value: this.bridge.token },
        ],
      };
      const isPi =
        agent.id === 'pi' || /^pi-acp(?:\.(?:exe|cmd|[cm]?js))?$/i.test(basename(agent.file));
      this.isCodex = isCodexAgent(agent.id, agent.file);
      // 与本次 ToolBridgeServer 注册快照一致，需要另行确认的生成工具不在 MCP 清单中。
      if (this.isCodex) {
        for (const tool of pluginTools)
          if (!tool.requiresConfirmation) this.codexPluginTools.add(tool.name);
      }
      const isClaude =
        agent.id === 'claude' ||
        /^claude-agent-acp(?:\.(?:exe|cmd|[cm]?js))?$/i.test(basename(agent.file));
      const codexCli =
        this.isCodex && !process.env.CODEX_PATH
          ? resolveCodexCli(dirs, dirname(agent.file))
          : undefined;
      const claudeCli =
        isClaude && !process.env.CLAUDE_CODE_EXECUTABLE
          ? resolveClaudeCli(dirs, dirname(agent.file))
          : undefined;
      const cwd = isPi ? this.bridge.directory : host.directory;
      const env = isPi
        ? preparePiSession(
            cwd,
            dirs,
            mcp,
            pluginTools.map((t) => t.name),
            builtin ? this.builtinSession() : undefined,
          )
        : codexCli
          ? { CODEX_PATH: codexCli }
          : claudeCli
            ? { CLAUDE_CODE_EXECUTABLE: claudeCli }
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
      const agentKey = agentCacheKey(agent.spec);
      const saved = host.log.savedSession();
      let sessionId: string | undefined;
      let currentOptions: SessionConfigOption[] = [];
      // 适配器声明支持 loadSession 且上次会话归属同一通道时，优先续接历史上下文；失败自动回退新建。
      if (init.agentCapabilities?.loadSession && !isPi && saved && saved.agentKey === agentKey) {
        this.replayingLoad = true;
        try {
          const loaded = await connection.agent.request(
            'session/load',
            { sessionId: saved.sessionId, cwd, mcpServers: [mcp] },
            timeout,
          );
          this.lifetime.signal.throwIfAborted();
          sessionId = saved.sessionId;
          this.primedGuide = true;
          currentOptions =
            loaded &&
            typeof loaded === 'object' &&
            'configOptions' in loaded &&
            Array.isArray(loaded.configOptions)
              ? (loaded.configOptions as SessionConfigOption[])
              : [];
        } catch {
          if (this.isCodex) this.options = [];
          host.log.clearSavedSession();
        } finally {
          this.replayingLoad = false;
        }
      }
      if (!sessionId) {
        const session = await connection.agent.request('session/new', sessionRequest, timeout);
        this.lifetime.signal.throwIfAborted();
        sessionId = session.sessionId;
        currentOptions = session.configOptions ?? [];
      }
      this.sessionId = sessionId;
      host.log.saveSession(sessionId, agentKey, agent.id);
      // 握手成功后自动按本机缓存恢复上次选中的模型与思考深度；过期选项静默跳过。
      const cached = this.resolvedAgent ? host.cachedConfigs?.(this.resolvedAgent) : undefined;
      if (this.isCodex) {
        currentOptions = await this.ensureCodexReadOnly(
          currentOptions.length ? currentOptions : this.options,
        );
        this.lifetime.signal.throwIfAborted();
      }
      if (cached?.length && currentOptions.length) {
        for (const prev of cached) {
          if (this.isCodex && prev.id === 'mode') continue;
          if (builtin && prev.id !== 'thought_level') continue;
          const live = currentOptions.find((o) => o.id === prev.id);
          if (!live || String(live.currentValue) === prev.value) continue;
          const allowed =
            live.type === 'boolean'
              ? prev.value === 'true' || prev.value === 'false'
              : live.options
                  .flatMap((group) => ('group' in group ? group.options : [group]))
                  .some((o) => o.value === prev.value);
          if (!allowed) continue;
          try {
            const res = await connection.agent.request(
              'session/set_config_option',
              live.type === 'boolean'
                ? {
                    sessionId,
                    configId: live.id,
                    type: 'boolean',
                    value: prev.value === 'true',
                  }
                : { sessionId, configId: live.id, value: prev.value },
              timeout,
            );
            this.lifetime.signal.throwIfAborted();
            currentOptions = await this.ensureCodexReadOnly(res.configOptions);
            this.lifetime.signal.throwIfAborted();
          } catch {
            // 适配器拒绝旧缓存值时保留其当前默认值，不影响正常连接。
          }
        }
      }
      this.configs(currentOptions);
      if (this.availableCommands.length > 0) {
        host.log.setAvailableCommands(this.availableCommands);
      }
      host.log.connect({ status: 'ready', sessionId, agentId: agent.id });
    } catch (e) {
      const err = this.acpError(e, 'ACP 握手失败');
      await this.close(err);
      throw err;
    }
  }
  private builtinKey() {
    return this.host.preferredAgent?.id === 'builtin'
      ? this.host.builtinDirector?.apiKey
      : undefined;
  }
  private acpError(error: unknown, fallback: string) {
    const formatted = formatAcpError(error, fallback);
    return this.builtinKey()
      ? new Error(redactBuiltinText(formatted.message, this.builtinKey()))
      : formatted;
  }
  private builtinSession() {
    const files = builtinFiles(this.host.agentResolution?.bundledAdaptersDir);
    const config = this.host.builtinDirector;
    if (!files || !config || !this.host.configDir) throw new Error('内置导演配置不完整');
    this.builtinCatalog = files.catalog;
    return {
      ...files,
      config,
      systemPrompt: (this.host.skills ?? builtInDirectorSkills()).prompt('system'),
      directory: join(this.host.configDir, 'agents', 'builtin'),
    };
  }
  /** 后台预热会话连接，提前拉取模型与配置，与后续 prompt/configure 共享同一次握手。 */
  warmup(): Promise<void> {
    if (this.lifetime.signal.aborted) return Promise.resolve();
    return (this.starting ??= this.connect()).catch(() => {});
  }
  /** 回执在卡片落库后入队。只向本连接发送，每轮收尾时取出下一条，绝不跨会话重发。 */
  replyToUserRequest(text: string, references: PromptReference[]) {
    this.userReplies.push({ text, references });
    this.sendNextReply();
  }

  private sendNextReply() {
    if (!this.userReplies.length || this.prompting) return;
    // 未连接或握手中时由 prompt 负责建立连接；只有连接已失败或宿主已关闭才放弃发送。
    if (this.lifetime.signal.aborted || this.host.log.state.connection.status === 'failed') {
      this.discardReplies();
      return;
    }
    const next = this.userReplies.shift();
    if (!next) return;
    void this.prompt(next.text, undefined, next.references).catch((error: unknown) => {
      if (this.lifetime.signal.aborted) return;
      this.host.log.add('system', {
        kind: 'text',
        text: '请求卡已处理，回复导演失败。' + this.acpError(error, '发送失败').message,
      });
      this.sendNextReply();
    });
  }

  private discardReplies() {
    if (!this.userReplies.length) return;
    this.userReplies.length = 0;
    this.host.log.add('system', {
      kind: 'text',
      text: '智能体未连接，请求卡已处理，结果未发送给导演。',
    });
  }

  /** 连接就绪后再按当前作品解析引用，避免握手期间已删除的对象进入本轮消息。 */
  async prompt(
    text: string,
    selection?: CanvasSelectionContext,
    references?: PromptReference[],
    voiceNote?: VoiceNoteTarget,
    skills?: string[],
    attachments?: PromptAttachment[],
  ) {
    this.lifetime.signal.throwIfAborted();
    if (this.host.preferredAgent?.id === 'builtin') {
      if (!this.host.builtinDirector?.apiKey)
        throw new Error('未配置模型 Key，请前往「设置 → AI 导演」');
      if (!this.host.builtinDisclosureAccepted?.())
        throw new Error('请先确认内置导演的数据发送说明');
      const command = /^\s*\/([\w:-]+)(?:\s|$)/u.exec(text)?.[1];
      if (
        command &&
        !['compact', 'autocompact', 'session', 'steering', 'follow-up', 'name'].includes(command)
      )
        throw new Error('内置导演不支持此斜杠命令，请直接描述剪辑需求');
      text = redactBuiltinText(text, this.host.builtinDirector.apiKey);
    }
    if (this.prompting) throw new Error('请等待当前回合结束');
    this.prompting = true;
    this.selection = selection;
    const turnAbort = new AbortController();
    this.promptAbort = turnAbort;
    this.host.log.setPrompting(true);
    let startedTurn = false;
    try {
      await (this.starting ??= this.connect());
      // 上一回合可能在切回只读的请求完成前结束，下一回合必须等它结算。
      if (this.codexModeRequest) await this.codexModeRequest;
      turnAbort.signal.throwIfAborted();
      const sessionId = this.sessionId,
        connection = this.connection;
      if (!connection || !sessionId) throw new Error('ACP 尚未连接');
      const prompt: ContentBlock[] = [{ type: 'text', text }];
      const mode = this.host.permissionMode?.() ?? 'approval_required';
      if (!this.primedGuide && this.host.preferredAgent?.id !== 'builtin') {
        // 新会话首轮附带精简的 Linetest 导演操作引导，后续轮次不再重复发送；聊天记录仅保留用户原文。
        prompt.push({
          type: 'text',
          text: (this.host.skills ?? builtInDirectorSkills()).prompt('first-turn'),
        });
      }
      if (mode !== this.lastInformedPermissionMode) {
        this.lastInformedPermissionMode = mode;
        const modeHint = (this.host.skills ?? builtInDirectorSkills()).prompt(
          mode === 'approval_required' ? 'permission-approval' : 'permission-auto',
        );
        prompt.push({ type: 'text', text: modeHint });
      }
      if (selection) {
        const { image, ...context } = selection;
        prompt.push({ type: 'text', text: JSON.stringify(context) });
        if (image) {
          if (this.canReceiveImages()) prompt.push({ type: 'image', ...image });
          else prompt.push({ type: 'text', text: IMAGE_INPUT_NOTICE });
        }
      }
      const resolved =
        references?.length || voiceNote
          ? resolveTurnReferences(
              this.host.referenceSource(),
              references ?? [],
              text,
              voiceNote,
              this.builtinKey(),
            )
          : undefined;
      if (resolved?.text) prompt.push({ type: 'text', text: resolved.text });

      // 显式选中的导演技能与 ACP 原生技能/指令：
      // - Linetest 导演技能直接把核心指南注入本轮；
      // - ACP 技能/指令（前缀 `acp:`）将原生触发词（如 `$skill` 或 `/cmd`）前置到本轮消息正文。
      const skillTags: ChatSkillTag[] = [];
      const acpInvocations: string[] = [];
      if (skills?.length) {
        const hostSkills = this.host.skills;
        const loader =
          hostSkills?.readSkill && hostSkills?.getState ? hostSkills : builtInDirectorSkills();
        const available = loader.getState?.().availableSkills ?? [];
        const seenSkills = new Set<string>();
        const blocks: string[] = [];
        for (const rawId of skills) {
          if (seenSkills.has(rawId)) continue;
          seenSkills.add(rawId);
          if (rawId.startsWith('acp:')) {
            const cmdName = rawId.slice(4).trim();
            if (!cmdName) continue;
            const token =
              cmdName.startsWith('$') || cmdName.startsWith('/') ? cmdName : `/${cmdName}`;
            acpInvocations.push(token);
            const prettyLabel = cmdName.replace(/^\$(?:app-[0-9a-f]{16,}:)?/i, '');
            skillTags.push({ id: rawId, label: prettyLabel });
            continue;
          }
          try {
            const content = loader.readSkill?.(rawId);
            if (!content) continue;
            const meta = available.find((item) => item.id === rawId);
            const label = meta?.label ?? rawId;
            skillTags.push({ id: rawId, label });
            const capped =
              content.length > 6000
                ? content.slice(0, 6000) + '\n（已截断，完整细则可调 read_skill）'
                : content;
            blocks.push(`### 技能：${label}（${rawId}）\n${capped}`);
          } catch {
            // 未知技能静默忽略
          }
        }
        if (acpInvocations.length > 0 && prompt[0]?.type === 'text') {
          prompt[0] = { type: 'text', text: `${acpInvocations.join(' ')} ${prompt[0].text}` };
        }
        if (blocks.length > 0) {
          prompt.push({
            type: 'text',
            text: redactBuiltinText(
              '【用户指定技能】本轮请优先遵循以下技能规范：\n\n' + blocks.join('\n\n'),
              this.builtinKey(),
            ),
          });
        }
      }

      // 输入框临时附件（视觉参考图与参考文稿）：视觉图直传多模态通道，文稿脱敏后注入上下文。
      const attachmentTags: ChatAttachmentTag[] = [];
      if (attachments?.length) {
        let warnedNoVision = false;
        for (const att of attachments) {
          if (att.kind === 'image') {
            attachmentTags.push({ kind: 'image', name: att.name });
            prompt.push({
              type: 'text',
              text: `【视觉参考图：${att.name}】以下图片仅作为视觉/风格/构图参考，不是时间轴素材。`,
            });
            if (this.canReceiveImages()) {
              prompt.push({ type: 'image', mimeType: att.mimeType, data: att.data });
            } else if (!warnedNoVision) {
              warnedNoVision = true;
              prompt.push({ type: 'text', text: IMAGE_INPUT_NOTICE });
            }
          } else {
            attachmentTags.push({
              kind: 'document',
              name: att.name,
              ...(att.bytes !== undefined ? { bytes: att.bytes } : {}),
            });
            prompt.push({
              type: 'text',
              text: redactBuiltinText(`【参考文稿：${att.name}】\n${att.text}`, this.builtinKey()),
            });
          }
        }
      }

      this.host.log.startTurn(
        text,
        resolved?.references,
        skillTags.length || attachmentTags.length
          ? {
              ...(skillTags.length ? { skills: skillTags } : {}),
              ...(attachmentTags.length ? { attachments: attachmentTags } : {}),
            }
          : undefined,
      );
      startedTurn = true;
      let turnOutcome: 'completed' | 'interrupted' | 'failed' = 'completed';
      this.acceptStreamUpdates = true;
      try {
        this.primedGuide = true;
        const { stopReason } = await connection.agent.request(
          'session/prompt',
          { sessionId, prompt },
          { cancellationSignal: turnAbort.signal, stopWaitingOnCancel: true },
        );
        if (stopReason === 'cancelled') turnOutcome = 'interrupted';
      } catch (e) {
        if (turnAbort.signal.aborted && !this.lifetime.signal.aborted) {
          turnOutcome = 'interrupted';
          this.host.log.add('system', { kind: 'text', text: '已停止本轮生成。' });
          return;
        }
        if (this.released) {
          turnOutcome = 'interrupted';
          this.host.log.add('system', { kind: 'text', text: '离开作品时中断了本轮。' });
          return;
        }
        turnOutcome = 'failed';
        throw this.acpError(e, '智能体请求失败');
      } finally {
        this.acceptStreamUpdates = false;
        this.codexMcpCalls.clear();
        this.host.log.finishTurn(turnOutcome);
      }
    } catch (e) {
      if (turnAbort.signal.aborted && !this.lifetime.signal.aborted) {
        this.host.log.add('system', { kind: 'text', text: '已停止本轮生成。' });
        return;
      }
      // 用户已确认离开作品，握手阶段被打断的回合不再向界面报错。
      if (this.released) return;
      if (!startedTurn && !this.lifetime.signal.aborted)
        this.host.log.add('system', { kind: 'text', text: '本轮生成失败。' });
      throw e;
    } finally {
      try {
        if (!this.lifetime.signal.aborted)
          for (const id of this.nativeWrites.keys()) this.finishNative(id);
      } finally {
        this.prompting = false;
        // 停止后仍可能有旧回合的工具请求在途，下一轮开始前继续拒绝这些迟到调用。
        if (!turnAbort.signal.aborted) this.promptAbort = undefined;
        this.selection = undefined;
        this.host.log.setPrompting(false);
        this.sendNextReply();
      }
    }
  }
  /** 停止当前进行中的生成回合：向 ACP 发送标准 session/cancel 通知并解除挂起确认。 */
  async cancelPrompt(): Promise<void> {
    if (!this.prompting) return;
    // 本地任务不依赖适配器处理通知；等待写入期间新回合可能已接管会话。
    this.promptAbort?.abort(new Error('用户已取消本轮生成'));
    this.interactions.close();
    if (this.connection && this.sessionId) {
      try {
        await this.connection.agent.notify('session/cancel', { sessionId: this.sessionId });
      } catch {
        // 适配器已关闭或拒绝取消通知时仍需立即解除本地等待。
      }
    }
  }
  async configure(id: string, value: string) {
    this.lifetime.signal.throwIfAborted();
    // 预热尚未完成或界面展示缓存配置时，先等待共享握手完成再提交新值。
    if (!this.connection || !this.sessionId) {
      if (
        this.starting ||
        this.host.log.state.configOptions
          .find((o) => o.id === id)
          ?.options.some((o) => o.id === value)
      ) {
        await (this.starting ??= this.connect());
      }
    }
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
    const options = await this.ensureCodexReadOnly(response.configOptions);
    this.lifetime.signal.throwIfAborted();
    this.configs(options);
  }
  respondPermission(id: string, option: string | null) {
    this.interactions.respondPermission(id, option);
  }
  close(failure?: Error): Promise<void> {
    return (this.closing ??= this.shutdown(failure));
  }
  private async shutdown(failure?: Error) {
    if (!failure) this.released = true;
    this.lifetime.abort();
    this.codexMcpCalls.clear();
    try {
      this.discardReplies();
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
    this.availableCommands = [];
    this.host.log.configure([]);
    this.host.log.setAvailableCommands([]);
    this.host.log.connect(
      failure ? { status: 'failed', message: failure.message } : { status: 'disconnected' },
    );
    this.host.log.setPrompting(false);
  }
}
