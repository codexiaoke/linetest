import { mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { dirname, relative, sep } from 'node:path';
import {
  client,
  type RequestPermissionRequest,
  type SessionConfigOption,
  type SessionNotification,
} from '@agentclientprotocol/sdk';
import { isMp4Header, StagingScenePathSchema, type AcpAvailableCommand } from '@linetest/contracts';
import { mediaMime } from '../../domains/media/index.js';
import { fileAccess, FileDenied } from '../../infra/acp-policy.js';
import { createFileAtomic, writeFileAtomic } from '../../infra/atomic-fs.js';
import { isReferenceMediaPath } from '../../infra/local-path-policy.js';
import type { TextRedaction } from '../builtin/engine/redaction.js';
import type { StreamChunkCoalescer } from '../session/chunk-coalescer.js';
import type { AcpInteractions } from './acp-interactions.js';
import {
  displayAcpContent,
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
  readonly onSegment: (kind: 'text' | 'thought' | 'tool', id?: string | null) => void;
  readonly redact: TextRedaction | undefined;
  readonly files: Map<string, ReturnType<typeof fileAccess>>;
  readonly reportDenial: (text: string) => void;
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

// 不能把记住授权的 ID 当成单次授权，即使适配器误标了 kind。
const persistent = new Set([
  'allow_always',
  'allow_session',
  'allow_for_session',
  'allow_permissions_session',
  'accept_execpolicy_amendment',
]);

function reportDenial(hooks: AcpRouterHooks, reason: string) {
  const text =
    '【Linetest 系统说明】刚才那一步没有执行。' + reason + '换个做法，接着做原来的任务。';
  hooks.reportDenial(hooks.host.redactSecrets?.(text) ?? text);
}

function proxyFile(hooks: AcpRouterHooks, action: 'read' | 'write', path: string) {
  try {
    return hooks.host.policy.file(action, path);
  } catch (error) {
    if (error instanceof FileDenied) reportDenial(hooks, error.message);
    throw error;
  }
}

function decidePermission(hooks: AcpRouterHooks, req: RequestPermissionRequest) {
  hooks.assertSession(req.sessionId);
  hooks.chunks.flush();
  const id = req.toolCall.toolCallId;
  const result = hooks.host.policy.permission(req.toolCall, hooks.files.get(id));
  const once = req.options.find((o) => o.kind === 'allow_once' && !persistent.has(o.optionId));
  if (result.decision === 'allow' && once) {
    if (result.staging.length) hooks.nativeWrites.set(id, result.staging);
    return { outcome: { outcome: 'selected' as const, optionId: once.optionId } };
  }

  const reason =
    result.decision === 'deny'
      ? result.reason
      : '这个请求只有长期授权的选项，Linetest 不替用户长期授权。换一个只需这一次授权的做法。';
  reportDenial(hooks, reason);
  // Codex 的 decline 和 cancel 同为 reject_once，只有前者让导演直接继续。
  const rejections = req.options.filter(
    (o) => o.kind === 'reject_once' && !persistent.has(o.optionId),
  );
  const option = rejections.find((o) => o.optionId === 'decline') ?? rejections[0];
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
  // Codex 可能只在开始通知的 diff 里给出移动目标，权限请求本身只带源位置。
  if (u.sessionUpdate === 'tool_call') hooks.files.delete(u.toolCallId);
  const access = fileAccess(u);
  const previous = hooks.files.get(u.toolCallId);
  if (previous) {
    for (const path of access.paths) previous.paths.add(path);
    previous.write ||= access.write;
  } else if (access.paths.size || access.write) hooks.files.set(u.toolCallId, access);
  hooks.host.log.upsertToolCall(toToolCallPatch(u, key));
  if (u.status === 'completed' || u.status === 'failed') hooks.files.delete(u.toolCallId);
  if (u.sessionUpdate === 'tool_call_update' && u.status === 'completed') {
    hooks.finishNative(u.toolCallId);
  }
}

function handleActiveStreamUpdate(hooks: AcpRouterHooks, u: SessionNotification['update']) {
  const key = hooks.redact;
  if (u.sessionUpdate === 'agent_message_chunk' || u.sessionUpdate === 'agent_thought_chunk') {
    const kind = u.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thought';
    const text = displayAcpContent(u.content);
    if (text) hooks.onSegment(kind, u.messageId);
    hooks.chunks.push(kind, u.content.type === 'text' ? text : '\n\n' + text + '\n\n');
    return;
  }
  // 所有非文本通知都是顺序屏障，工具状态、计划等不能早于上一段增量进入快照。
  hooks.chunks.flush();
  if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
    if (u.sessionUpdate === 'tool_call') hooks.onSegment('tool');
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
  '参考素材文件夹只收图片、视频或音频：内容用 Base64 传入，扩展名要和实际格式一致。';

const AUDIO_HEADER_CHECKS: Record<string, (bytes: Buffer) => boolean> = {
  'audio/wav': (bytes) =>
    bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WAVE',
  'audio/mpeg': (bytes) =>
    bytes.toString('latin1', 0, 3) === 'ID3' ||
    (bytes.length >= 2 && bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0),
  'audio/flac': (bytes) => bytes.toString('latin1', 0, 4) === 'fLaC',
  'audio/ogg': (bytes) => bytes.toString('latin1', 0, 4) === 'OggS',
  'audio/mp4': isMp4Header,
  'audio/aac': (bytes) =>
    bytes.toString('latin1', 0, 4) === 'ADIF' ||
    (bytes.length >= 2 && bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xf6) === 0xf0),
};

function matchesAudioHeader(mime: string, bytes: Buffer): boolean {
  return AUDIO_HEADER_CHECKS[mime]?.(bytes) ?? false;
}

function matchesMediaHeader(mime: string, bytes: Buffer) {
  if (mime.startsWith('audio/')) return matchesAudioHeader(mime, bytes);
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
  writeFileAtomic(host.policy.file('write', file), bytes);
}

/** 构造 ACP 客户端协议处理器：统一接管权限路由、澄清表单、受限文件读写与流式会话更新。 */
export function createAcpClientHandlers(hooks: AcpRouterHooks) {
  return client()
    .onRequest('session/request_permission', ({ params }) => decidePermission(hooks, params))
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
      const content = readFileSync(proxyFile(hooks, 'read', params.path), 'utf8');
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
      const file = proxyFile(hooks, 'write', params.path);
      const name = relativeWorkPath(hooks.host.directory, file);
      if (isReferenceMediaPath(name)) {
        writeReference(hooks.host, file, params.content);
        return {};
      }
      if (!StagingScenePathSchema.safeParse(name).success) {
        writeFileAtomic(file, params.content);
        return {};
      }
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

function relativeWorkPath(directory: string, target: string): string {
  return relative(directory, target).split(sep).join('/');
}
