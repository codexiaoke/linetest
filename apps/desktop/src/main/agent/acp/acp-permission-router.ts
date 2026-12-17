import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { relative, sep } from 'node:path';
import {
  client,
  type RequestPermissionRequest,
  type SessionConfigOption,
  type SessionNotification,
} from '@agentclientprotocol/sdk';
import { VideoToolSchemas, type AcpAvailableCommand } from '@linetest/contracts';
import type { z } from 'zod';
import { createFileAtomic } from '../../infra/atomic-fs.js';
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
  readonly codexMcpCalls: Map<string, z.infer<typeof mcpToolSchema>>;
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

/** Codex 审批可能只带调用 ID。只信任本轮结构化输入，显式输入与已记录的服务或工具冲突时不放行。 */
function isLinetestTool(
  hooks: AcpRouterHooks,
  call: RequestPermissionRequest['toolCall'],
): boolean {
  const recorded = hooks.codexMcpCalls.get(call.toolCallId);
  const input = call.rawInput == null ? recorded : mcpToolSchema.safeParse(call.rawInput).data;
  if (input?.server !== LINETEST_MCP_SERVER) return false;
  if (recorded && (recorded.server !== input.server || recorded.tool !== input.tool)) return false;
  return Object.hasOwn(VideoToolSchemas, input.tool) || hooks.codexPluginTools.has(input.tool);
}

/** Codex 本机命令逐次确认：只给用户“允许这一次”和逐次拒绝，去掉会话级、前缀规则与网络白名单等记住授权的选项。 */
function askPermission(hooks: AcpRouterHooks, req: RequestPermissionRequest, signal: AbortSignal) {
  if (!hooks.isCodex()) return hooks.interactions.permission(req, signal);
  const options = req.options.filter((o) => o.kind === 'allow_once' || o.kind === 'reject_once');
  return hooks.interactions.permission({ ...req, options }, signal);
}

function selectCodexLinetestOption(req: RequestPermissionRequest) {
  return (
    req.options.find(
      (o) =>
        o.kind === 'allow_once' && o.optionId !== 'allow_session' && o.optionId !== 'allow_always',
    ) ?? req.options.find((o) => o.optionId === 'allow_once')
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
  if (decision === 'ask' && hooks.isCodex() && isLinetestTool(hooks, req.toolCall)) {
    const once = selectCodexLinetestOption(req);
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
  if (hooks.isCodex() && (u.sessionUpdate === 'tool_call' || u.rawInput != null)) {
    const input = mcpToolSchema.safeParse(u.rawInput).data;
    if (input) hooks.codexMcpCalls.set(u.toolCallId, input);
    else hooks.codexMcpCalls.delete(u.toolCallId);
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
