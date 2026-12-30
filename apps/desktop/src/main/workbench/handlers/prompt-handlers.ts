import { deriveWorkTitle, UNTITLED_WORK_TITLE } from '@linetest/contracts';
import { BuiltinDirectorHost } from '../../agent/builtin/engine/index.js';
import { authorizeUserMessagePaths } from '../../domains/work/index.js';
import { makeAcpHost } from '../acp-bridge.js';
import { syncRecentTitle } from '../open-work.js';
import { invalidateAuthorizedFolders } from '../snapshot-cache.js';
import type { HostRequest, OpenWork, WorkbenchHostContext } from '../types.js';
import { assertWorkStillOpen } from '../voice-align.js';
import { importSingleAsset } from './media-handlers.js';

type Req<T extends HostRequest['type']> = Extract<HostRequest, { type: T }>;

/** 仅处理用户本次键入的正文，不能从附件、工具回执、导演补充提示或历史回放推导授权。 */
async function prepareMentionedPaths(
  ctx: WorkbenchHostContext,
  current: OpenWork,
  text: string,
  queuedFor?: string,
) {
  const { editor, acp } = current;
  const conversationId = editor.log.state.activeConversationId;
  ctx.shutdown.signal.throwIfAborted();
  if (current.disposed || editor.repo.requiresReopen)
    throw new Error('请重新打开作品以恢复磁盘状态');
  const { mediaPaths, changed } = authorizeUserMessagePaths(editor.repo.directory, text);
  if (changed) {
    invalidateAuthorizedFolders(ctx);
    ctx.broadcast();
  }
  for (const path of mediaPaths) {
    const before = editor.repo.work;
    try {
      await importSingleAsset(ctx, current, path, { type: 'import_asset' });
    } catch (error) {
      // 选中的外部文件可能已移走或无法读取。作品落盘失败不能伪装成导入成功。
      if (!(error instanceof Error && 'path' in error && error.path === path)) throw error;
    }
    assertWorkStillOpen(ctx, current, ctx.shutdown.signal);
    if (
      current.acp !== acp ||
      (queuedFor
        ? !editor.log.state.conversations.some((item) => item.id === queuedFor)
        : editor.log.state.activeConversationId !== conversationId)
    ) {
      throw new Error('导入期间对话已切换，请重新发送');
    }
    if (editor.repo.work !== before) ctx.broadcast();
  }
}

function queueFor(current: OpenWork) {
  const queue = current.acp.promptQueue;
  if (!queue) throw new Error('这条排队消息已发送或已移除');
  return queue;
}

async function steer(
  ctx: WorkbenchHostContext,
  current: OpenWork,
  text: string,
  steerMessageId?: string,
) {
  const { acp, editor } = current;
  if (!acp.steer) throw new Error('当前导演不支持插话');
  // 先拒绝空闲对话，避免一条无法送出的引导授权目录或导入媒体。
  const { prompting, activeConversationId } = editor.log.state;
  if (!prompting || !text.trim()) throw new Error('当前对话没有可插话的回合');
  await prepareMentionedPaths(ctx, current, text);
  if (current.acp !== acp || editor.log.state.activeConversationId !== activeConversationId)
    throw new Error('导入期间对话已切换，请重新发送');
  return steerMessageId ? acp.steer(text, steerMessageId) : acp.steer(text);
}

function reconnect(ctx: WorkbenchHostContext, current: OpenWork) {
  if (
    current.editor.log.state.connection.status !== 'failed' ||
    current.acp instanceof BuiltinDirectorHost
  )
    return;
  const previous = current.acp.promptQueue;
  current.acp = makeAcpHost(ctx, current);
  if (current.acp.promptQueue) previous?.retryIn(current.acp.promptQueue);
  current.editor.log.connect({ status: 'disconnected' });
}

/** 空白作品收到首条有效指令时先派生临时标题；仍保留 prompt 来源，方便导演定稿后升级为正式片名。 */
function deriveInitialPromptTitle(ctx: WorkbenchHostContext, current: OpenWork, rawText: string) {
  if (current.episodeId || current.disposed || current.editor.repo.requiresReopen) return;
  const work = current.editor.repo.work;
  if (work.metadata.title !== UNTITLED_WORK_TITLE || work.metadata.titleSource !== 'prompt') return;
  const derived = deriveWorkTitle('', rawText);
  if (derived.title === UNTITLED_WORK_TITLE) return;
  try {
    current.editor.repo.save({
      ...work,
      metadata: { ...work.metadata, title: derived.title, titleSource: derived.titleSource },
    });
    current.editor.refreshPlans();
    syncRecentTitle(ctx, current);
    ctx.broadcast();
  } catch {
    // 临时标题派生失败不阻断发送消息。
  }
}

async function submit(
  ctx: WorkbenchHostContext,
  current: OpenWork,
  req: Req<'send_prompt' | 'queue_prompt'>,
) {
  const { log } = current.editor;
  const { type, text, ...options } = req;
  if (options.voiceNote && options.voiceNote.conversationId !== log.state.activeConversationId)
    throw new Error('对话已切换，请重新录音');
  deriveInitialPromptTitle(ctx, current, text);
  // 排队请求到达时回合可能刚结束，空闲且未暂停就直接发送，避免消息停在队列里没人取。
  const idle = !log.state.prompting && !current.acp.promptQueue?.paused;
  if (type === 'send_prompt' || idle) {
    reconnect(ctx, current);
    await prepareMentionedPaths(ctx, current, text);
    return current.acp.prompt(text, options);
  }
  // 排队本身不导入文件、不授权路径；执行时只认发起对话，允许内置导演在后台继续。
  const { prompting, activeConversationId } = log.state;
  const id = activeConversationId ?? log.createConversation();
  // 外接首轮握手时可能尚无本地对话，创建 ID 后须继承正在生成的状态。
  if (!activeConversationId && prompting) log.setConversationPrompting(id, true);
  if (options.voiceNote && !activeConversationId) options.voiceNote.conversationId = id;
  queueFor(current).enqueue({
    text: ctx.redact(text),
    options,
    prepare: () => prepareMentionedPaths(ctx, current, text, id),
  });
  ctx.broadcast();
}

/** 所有 ID 都只在当前对话查找，旧快照的操作不能移动其他对话中的消息。 */
export const promptHandlers = {
  send_prompt: submit,
  queue_prompt: submit,
  remove_queued_prompt: (
    ctx: WorkbenchHostContext,
    current: OpenWork,
    req: Req<'remove_queued_prompt'>,
  ) => {
    queueFor(current).remove(req.id);
    ctx.broadcast();
  },
  steer_queued_prompt: async (
    ctx: WorkbenchHostContext,
    current: OpenWork,
    req: Req<'steer_queued_prompt'>,
  ) => {
    try {
      await queueFor(current).steer(req.id, (text, steerMessageId) =>
        steer(ctx, current, text, steerMessageId),
      );
    } finally {
      ctx.broadcast();
    }
  },
  send_queued_prompt: (
    ctx: WorkbenchHostContext,
    current: OpenWork,
    req: Req<'send_queued_prompt'>,
  ) => {
    const item = queueFor(current).get(req.id);
    reconnect(ctx, current);
    return current.acp.prompt(item.text, item.options, req.id);
  },
  steer_prompt: async (ctx: WorkbenchHostContext, current: OpenWork, req: Req<'steer_prompt'>) => {
    try {
      await steer(ctx, current, req.text);
    } finally {
      // 外接导演握手期间的插话会转入队首，队列变化不经过会话日志。
      ctx.broadcast();
    }
  },
};
