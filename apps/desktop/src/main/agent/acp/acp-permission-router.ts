import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { dirname, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  client,
  type RequestPermissionRequest,
  type SessionConfigOption,
  type SessionNotification,
} from '@agentclientprotocol/sdk';
import { isMp4Header, VideoToolSchemas, type AcpAvailableCommand } from '@linetest/contracts';
import { z } from 'zod';
import { LOCAL_MEDIA_LIBRARY_PLUGIN_ID } from '../../domains/plugins/index.js';
import { mediaMime } from '../../domains/media/index.js';
import {
  classifyLocalFile,
  isSafeLocalRelativePath,
  resolveAuthorizedFile,
} from '../../domains/work/index.js';
import { createFileAtomic } from '../../infra/atomic-fs.js';
import { isReferenceMediaPath } from '../../infra/local-path-policy.js';
import type { TextRedaction } from '../builtin/engine/redaction.js';
import type { StreamChunkCoalescer } from '../session/chunk-coalescer.js';
import type { AcpInteractions } from './acp-interactions.js';
import {
  LINETEST_MCP_SERVER,
  mcpToolSchema,
  normalizeAvailableCommands,
  normalizePlanEntries,
  toToolCallPatch,
  type AcpHostOptions,
} from './acp-stream-utils.js';

export interface AcpRouterHooks {
  readonly host: AcpHostOptions;
  readonly chunks: StreamChunkCoalescer;
  readonly interactions: AcpInteractions;
  readonly lifetime: AbortSignal;
  readonly isCodex: () => boolean;
  readonly sessionId: () => string | undefined;
  readonly replayingLoad: () => boolean;
  readonly acceptStreamUpdates: () => boolean;
  readonly redact: TextRedaction | undefined;
  readonly mcpCalls: Map<string, z.infer<typeof localToolSchema>>;
  readonly codexPluginTools: ReadonlySet<string>;
  readonly nativeWrites: Map<string, string[]>;
  readonly assertSession: (id: string) => void;
  readonly setDraftOptions: (options: SessionConfigOption[]) => void;
  readonly applyConfigs: (options: SessionConfigOption[]) => void;
  readonly setAvailableCommands: (commands: AcpAvailableCommand[]) => void;
  readonly ensureCodexReadOnly: (
    options: SessionConfigOption[],
  ) => SessionConfigOption[] | Promise<SessionConfigOption[]>;
  readonly stagePath: (path: string) => void;
  readonly finishNative: (id: string) => void;
}

// 仅接受已明确标明服务与工具的 MCP 调用，混入命令、工作目录等额外字段时不能借用本地权限。
const localToolSchema = mcpToolSchema.strict().extend({ arguments: z.unknown().optional() });
const importOnly = z.strictObject({
  importFrom: VideoToolSchemas.inspect_media.input.shape.importFrom,
});

function parseMcpCall(hooks: AcpRouterHooks, raw: unknown) {
  if (hooks.isCodex()) return mcpToolSchema.safeParse(raw).data;
  const input = localToolSchema.safeParse(raw).data;
  if (input?.tool === 'inspect_media') return input;
  if (input?.tool === 'search_media_library') return { arguments: {}, ...input };
  return mcpToolSchema.safeParse(raw).data;
}

/** 非 Codex 只免去这两类本地调用的额外审批。工具执行时仍由作品宿主按实时授权清单解析。 */
function isLocalMediaCall(host: AcpHostOptions, input: z.infer<typeof localToolSchema>): boolean {
  const search = host
    .pluginTools?.()
    .find(
      (tool) =>
        tool.pluginId === LOCAL_MEDIA_LIBRARY_PLUGIN_ID &&
        tool.name === 'search_media_library' &&
        !tool.requiresConfirmation,
    );
  if (input.tool === 'search_media_library') {
    return search?.inputSchema.safeParse(input.arguments).success === true;
  }
  if (input.tool !== 'inspect_media') return false;
  const source = importOnly.safeParse(input.arguments).data?.importFrom;
  // 批次可能混有联网下载或生成请求，不能借用单个本地文件的免审权限。
  if (Array.isArray(source)) return false;
  if (source?.source !== 'local' || !isSafeLocalRelativePath(source.relativePath)) return false;
  const kind = classifyLocalFile(source.relativePath);
  if (!kind || kind === 'document') return false;
  if (source.folderId === LOCAL_MEDIA_LIBRARY_PLUGIN_ID) return Boolean(search);
  try {
    resolveAuthorizedFile(host.directory, source.folderId, source.relativePath);
    return true;
  } catch {
    return false;
  }
}

/** 只信任本轮结构化输入。仅有调用 ID 时沿用本轮报告，不能用相同 ID 把生成请求改成免审操作。 */
function canAllowOnce(hooks: AcpRouterHooks, call: RequestPermissionRequest['toolCall']): boolean {
  const recorded = hooks.mcpCalls.get(call.toolCallId);
  const input = call.rawInput == null ? recorded : parseMcpCall(hooks, call.rawInput);
  if (input?.server !== LINETEST_MCP_SERVER) return false;
  if (recorded && !isDeepStrictEqual(recorded, input)) return false;
  if (hooks.isCodex()) {
    return Object.hasOwn(VideoToolSchemas, input.tool) || hooks.codexPluginTools.has(input.tool);
  }
  if (call.kind && call.kind !== 'execute' && call.kind !== 'other') return false;
  if (call.locations?.length || call.content?.length) return false;
  return isLocalMediaCall(hooks.host, input);
}

/** Codex 本机命令逐次确认：只给用户“允许这一次”和逐次拒绝，去掉会话级、前缀规则与网络白名单等记住授权的选项。 */
function askPermission(hooks: AcpRouterHooks, req: RequestPermissionRequest, signal: AbortSignal) {
  if (!hooks.isCodex()) return hooks.interactions.permission(req, signal);
  const options = req.options.filter((o) => o.kind === 'allow_once' || o.kind === 'reject_once');
  return hooks.interactions.permission({ ...req, options }, signal);
}

function selectOnceOption(req: RequestPermissionRequest, codex: boolean) {
  return (
    req.options.find(
      (o) =>
        o.kind === 'allow_once' && o.optionId !== 'allow_session' && o.optionId !== 'allow_always',
    ) ?? (codex ? req.options.find((o) => o.optionId === 'allow_once') : undefined)
  );
}

function decidePermission(
  hooks: AcpRouterHooks,
  req: RequestPermissionRequest,
  signal: AbortSignal,
) {
  hooks.assertSession(req.sessionId);
  hooks.chunks.flush();
  const { decision, staging } = hooks.host.policy.permission(req.toolCall, hooks.isCodex());
  if (decision === 'confirm') return askPermission(hooks, req, signal);
  if (staging.length && req.options.some((option) => option.kind === 'allow_once')) {
    hooks.nativeWrites.set(req.toolCall.toolCallId, staging);
  }
  // 宿主工具仍由工具桥校验并走修改卡流程，每次只准许本次调用，不让 Codex 记住授权。
  if (decision === 'ask' && canAllowOnce(hooks, req.toolCall)) {
    const once = selectOnceOption(req, hooks.isCodex());
    if (!once) return askPermission(hooks, req, signal);
    return { outcome: { outcome: 'selected' as const, optionId: once.optionId } };
  }
  if (decision === 'ask') {
    const mode = hooks.host.permissionMode?.() ?? 'approval_required';
    // 越界与清单路径仍由 AcpPolicy 硬拒绝（deny）；仅在 auto / full_access 下自动放行可审批项（ask）。
    if (mode === 'auto' || mode === 'full_access') {
      const allow = req.options.find((o) => o.kind === 'allow_once');
      if (allow) return { outcome: { outcome: 'selected' as const, optionId: allow.optionId } };
    }
    return askPermission(hooks, req, signal);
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

function handleToolCallUpdate(
  hooks: AcpRouterHooks,
  u: Extract<SessionNotification['update'], { sessionUpdate: 'tool_call' | 'tool_call_update' }>,
  key: TextRedaction | undefined,
) {
  // 仅状态更新不覆盖原输入；新调用或替换输入失去身份时清除旧关联。
  if (u.sessionUpdate === 'tool_call' || u.rawInput != null) {
    const input = parseMcpCall(hooks, u.rawInput);
    if (input) hooks.mcpCalls.set(u.toolCallId, input);
    else hooks.mcpCalls.delete(u.toolCallId);
  }
  hooks.host.log.upsertToolCall(toToolCallPatch(u, key));
  if (u.sessionUpdate === 'tool_call_update' && u.status === 'completed') {
    hooks.finishNative(u.toolCallId);
  }
}

function handleActiveStreamUpdate(hooks: AcpRouterHooks, u: SessionNotification['update']) {
  const key = hooks.redact;
  if (
    (u.sessionUpdate === 'agent_message_chunk' || u.sessionUpdate === 'agent_thought_chunk') &&
    u.content.type === 'text'
  ) {
    hooks.chunks.push(
      u.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thought',
      u.content.text,
    );
    return;
  }
  // 所有非文本通知都是顺序屏障，工具状态、计划等不能早于上一段增量进入快照。
  hooks.chunks.flush();
  if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
    handleToolCallUpdate(hooks, u, key);
    return;
  }
  if (u.sessionUpdate === 'plan') {
    const entries = normalizePlanEntries(u.entries, key);
    if (entries.length > 0) hooks.host.log.setPlan(entries);
  }
}

async function handleSessionUpdate(hooks: AcpRouterHooks, params: SessionNotification) {
  const u = params.update;
  if (u.sessionUpdate === 'available_commands_update') {
    hooks.chunks.flush();
    const commands = normalizeAvailableCommands(u.availableCommands);
    hooks.setAvailableCommands(commands);
    if (hooks.sessionId() && !hooks.lifetime.aborted) {
      hooks.host.log.setAvailableCommands(commands);
    }
    return;
  }
  // 回放期间可能只有配置通知。握手收齐后统一锁定模式，避免提前覆盖待恢复的模型缓存。
  if (hooks.isCodex() && !hooks.sessionId() && u.sessionUpdate === 'config_option_update') {
    hooks.setDraftOptions(u.configOptions);
    return;
  }
  // session/load 回放阶段屏蔽历史消息与工具重放，仅同步最新会话配置选项。
  if (hooks.replayingLoad()) {
    if (u.sessionUpdate === 'config_option_update') hooks.applyConfigs(u.configOptions);
    return;
  }
  hooks.assertSession(params.sessionId);
  if (u.sessionUpdate === 'config_option_update') {
    hooks.chunks.flush();
    const options = await hooks.ensureCodexReadOnly(u.configOptions);
    if (!hooks.lifetime.aborted) hooks.applyConfigs(options);
    return;
  }
  // 仅在活跃 session/prompt 执行期间接收消息、思考、工具与计划流；
  // 连接/预热/session/new 阶段屏蔽 pi-acp 等适配器发出的启动横幅（如 Skills/Extensions 列表），避免污染对话。
  if (!hooks.acceptStreamUpdates()) return;
  handleActiveStreamUpdate(hooks, u);
}

const INVALID_REFERENCE =
  '参考图文件夹只收图片或视频：内容用 Base64 传入，扩展名要和实际格式一致，不能覆盖已有文件。';

function matchesMediaHeader(mime: string, bytes: Buffer) {
  switch (mime) {
    case 'image/png':
      return bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
    case 'image/jpeg':
      return bytes.subarray(0, 3).toString('hex') === 'ffd8ff';
    case 'image/webp':
      return (
        bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP'
      );
    case 'video/mp4':
    case 'video/quicktime':
      return isMp4Header(bytes);
    case 'video/webm':
      return bytes.subarray(0, 4).toString('hex') === '1a45dfa3';
    default:
      return false;
  }
}

/** ACP 文件代理只传文本，不能把编码文本或任意脚本当作媒体保存。 */
function writeReference(host: AcpHostOptions, file: string, content: string) {
  const mime = mediaMime(file);
  const encoded = content.trim();
  const bytes = Buffer.from(encoded, 'base64');
  if (!mime || bytes.toString('base64') !== encoded || !matchesMediaHeader(mime, bytes)) {
    throw new Error(INVALID_REFERENCE);
  }
  mkdirSync(dirname(file), { recursive: true });
  createFileAtomic(host.policy.file('write', file), bytes);
}

/** 构造 ACP 客户端协议处理器：统一接管权限路由、澄清表单、受限文件读写与流式会话更新。 */
export function createAcpClientHandlers(hooks: AcpRouterHooks) {
  return client()
    .onRequest('session/request_permission', ({ params, signal }) =>
      decidePermission(hooks, params, signal),
    )
    .onRequest('elicitation/create', ({ params, signal }) => {
      if ('sessionId' in params && typeof params.sessionId === 'string') {
        hooks.assertSession(params.sessionId);
      }
      hooks.lifetime.throwIfAborted();
      hooks.chunks.flush();
      return hooks.interactions.clarify(params, signal);
    })
    .onRequest('fs/read_text_file', ({ params }) => {
      hooks.assertSession(params.sessionId);
      hooks.chunks.flush();
      const content = readFileSync(hooks.host.policy.file('read', params.path), 'utf8');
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
      hooks.assertSession(params.sessionId);
      hooks.chunks.flush();
      const file = hooks.host.policy.file('write', params.path);
      if (isReferenceMediaPath(relativeWorkPath(hooks.host.directory, file))) {
        writeReference(hooks.host, file, params.content);
        return {};
      }
      if (existsSync(file)) throw new Error('候选文件已存在，请使用新名称');
      createFileAtomic(file, params.content);
      try {
        hooks.stagePath(file);
      } catch (e) {
        unlinkSync(file);
        throw e;
      }
      for (const [id, paths] of hooks.nativeWrites) {
        hooks.nativeWrites.set(
          id,
          paths.filter((p) => p !== file),
        );
      }
      return {};
    })
    .onNotification('session/update', ({ params }) => handleSessionUpdate(hooks, params));
}

export function relativeWorkPath(directory: string, target: string): string {
  return relative(directory, target).split(sep).join('/');
}
