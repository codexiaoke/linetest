import { agentCacheKey, BUILTIN_DIRECTOR, type PreferredAgent } from '@linetest/contracts';
import { isCodexAgent } from '../../agent/acp/agent-channel-catalog.js';
import { BuiltinDirectorHost } from '../../agent/builtin/engine/index.js';
import { builtinFiles } from '../../agent/builtin/builtin-director.js';
import { chooseRequestFiles, respondToUserRequest } from '../../agent/session/user-requests.js';
import { authorizeUserMessagePaths } from '../../domains/work/index.js';
import { makeAcpHost, rebuildAgentHost, refreshAgentDetection, workAgent } from '../acp-bridge.js';
import { invalidateAuthorizedFolders } from '../snapshot-cache.js';
import type { HostRequest, OpenWork, WorkbenchHostContext } from '../types.js';
import { assertWorkStillOpen } from '../voice-align.js';
import { importSingleAsset } from './media-handlers.js';

type Req<T extends HostRequest['type']> = Extract<HostRequest, { type: T }>;
type SwitchConversationReq = Req<
  'create_conversation' | 'select_conversation' | 'delete_conversation'
>;

function reloadDirectorSkills(ctx: WorkbenchHostContext): void {
  ctx.skillsState = ctx.skills.reload();
  ctx.broadcast();
}

async function resetAgentSession(
  ctx: WorkbenchHostContext,
  req: Req<'reset_session'>,
): Promise<void> {
  const current = ctx.current;
  if (!current) throw new Error('请先打开作品');
  await current.acp.close();
  current.editor.log.clearSavedSession();
  if (req.clearHistory) {
    current.editor.endPreview();
    current.editor.log.clearMessages();
  }
  rebuildAgentHost(ctx, current);
  ctx.broadcast();
}

function changeConversation(current: OpenWork, req: SwitchConversationReq) {
  const { log } = current.editor;
  if (req.type === 'create_conversation') log.createConversation();
  else if (req.type === 'select_conversation') log.selectConversation(req.conversationId);
  else log.deleteConversation(req.conversationId);
}

/** 内置导演以对话 ID 独立运行；外部 ACP 一次只绑定一条对话。 */
async function switchConversation(
  ctx: WorkbenchHostContext,
  req: SwitchConversationReq,
): Promise<void> {
  const current = ctx.current;
  if (!current) throw new Error('请先打开作品');
  const { log } = current.editor;
  if (req.type === 'select_conversation' && req.conversationId === log.state.activeConversationId)
    return;
  const leavesActive =
    req.type !== 'delete_conversation' || req.conversationId === log.state.activeConversationId;
  const builtin = current.acp instanceof BuiltinDirectorHost ? current.acp : undefined;
  if (
    req.type === 'select_conversation' &&
    !log.state.conversations.some((c) => c.id === req.conversationId)
  )
    throw new Error('会话不存在');
  if (req.type === 'delete_conversation') await builtin?.forgetConversation(req.conversationId);
  if (leavesActive) {
    ctx.voiceInput?.cancel.abort();
    if (!builtin) await current.acp.close();
    current.editor.endPreview();
  }
  changeConversation(current, req);
  if (!leavesActive) return;
  current.editor.refreshPlans();
  if (builtin) builtin.refreshConfigs();
  else rebuildAgentHost(ctx, current);
  ctx.broadcast();
}

async function setPreferredAgent(
  ctx: WorkbenchHostContext,
  req: Req<'set_preferred_agent'>,
): Promise<void> {
  const current = ctx.current;
  await current?.acp.close();
  try {
    ctx.writeConfig({
      ...ctx.preferences,
      preferredAgent: req.preferredAgent,
      agentSelectionExplicit: true,
    });
  } finally {
    // 偏好落盘失败时仍可按旧偏好重连；作品、消息和待审卡继续使用原编辑器。
    if (current) {
      current.selectedAgent = ctx.agents.selectedAgent();
      rebuildAgentHost(ctx, current, true);
    }
    ctx.broadcast();
  }
}

/** 安装私有适配器后重新探测；安装的正是当前（或未指定）通道时重连打开作品的会话。 */
async function prepareAgentAdapter(
  ctx: WorkbenchHostContext,
  req: Req<'prepare_agent_adapter'>,
): Promise<void> {
  if (!ctx.agents.beginPrepare(req.agentId)) return;
  ctx.broadcast();
  try {
    await ctx.agents.installAdapter(req.agentId);
    if (ctx.closed) return;
    ctx.agents.finishPrepare(req.agentId);
    await refreshAgentDetection(ctx);
    const shouldReconnect =
      !ctx.current?.selectedAgent || ctx.current.selectedAgent.id === req.agentId;
    if (shouldReconnect && ctx.current) {
      const opened = ctx.current;
      await ctx.sequence(async () => {
        if (ctx.current !== opened) return;
        await opened.acp.close();
        rebuildAgentHost(ctx, opened, true);
        ctx.broadcast();
      });
    }
  } catch (error) {
    ctx.agents.failPrepare(req.agentId, error);
    ctx.broadcast();
    throw error;
  } finally {
    if (ctx.agents.stopPreparing(req.agentId)) ctx.broadcast();
  }
}

function updateCachedAgentConfig(
  ctx: WorkbenchHostContext,
  targetAgent: PreferredAgent,
  id: string,
  value: string,
): void {
  const key = agentCacheKey(targetAgent);
  const cached = ctx.agents.configs[key];
  if (!cached?.length) return;
  const updated = cached.map((item) =>
    item.id === id && item.options.some((o) => o.id === value)
      ? { ...item, value, options: [...item.options] }
      : { ...item, options: [...item.options] },
  );
  ctx.agents.saveConfigs(targetAgent, updated);
}

async function switchSessionAgentConfig(
  ctx: WorkbenchHostContext,
  targetAgent: PreferredAgent,
  req: Req<'set_session_config'>,
): Promise<void> {
  if (targetAgent.id !== BUILTIN_DIRECTOR.id)
    updateCachedAgentConfig(ctx, targetAgent, req.id, req.value);
  await ctx.dispatch({ type: 'set_preferred_agent', preferredAgent: targetAgent });
  if (targetAgent.id === BUILTIN_DIRECTOR.id) await ctx.current?.acp.configure(req.id, req.value);
}

async function setSessionConfig(
  ctx: WorkbenchHostContext,
  current: OpenWork,
  req: Req<'set_session_config'>,
): Promise<void> {
  const targetAgent = req.agent;
  const active = workAgent(ctx, current);
  // 跨通道切换会先写目标缓存，不经过当前 ACP 连接的配置校验。
  const target = targetAgent ?? active;
  if (req.id === 'mode' && target && isCodexAgent(target.id, target.command)) {
    throw new Error('Codex 的只读模式由 Linetest 管理');
  }
  if (targetAgent && (!active || agentCacheKey(targetAgent) !== agentCacheKey(active))) {
    await switchSessionAgentConfig(ctx, targetAgent, req);
    return;
  }
  await current.acp.configure(req.id, req.value);
}

function respondToUserCard(
  ctx: WorkbenchHostContext,
  current: OpenWork,
  req: Req<'user_request_response'>,
) {
  const { acp } = current;
  const conversationId = current.editor.log.state.activeConversationId;
  return respondToUserRequest({
    host: current,
    config: ctx.speechRecognition.summary(),
    response: req,
    choose: ctx.options.chooseRequestFiles ?? chooseRequestFiles,
    importFiles: async (paths) => {
      // 系统选择框不占用生命周期队列。返回时先检查原作品和对话，再按内容指纹逐个登记。
      assertWorkStillOpen(ctx, current, ctx.shutdown.signal);
      if (current.acp !== acp || current.editor.log.state.activeConversationId !== conversationId)
        throw new Error('请求卡所属会话已切换');
      const ids = new Set<string>();
      for (const path of paths) {
        ids.add(await importSingleAsset(ctx, current, path, { type: 'import_asset' }));
      }
      return [...ids];
    },
  });
}

export const agentLifecycleHandlers = {
  reset_session: (ctx: WorkbenchHostContext, req: Req<'reset_session'>) =>
    ctx.sequence(() => resetAgentSession(ctx, req)),
  create_conversation: (ctx: WorkbenchHostContext, req: SwitchConversationReq) =>
    ctx.sequence(() => switchConversation(ctx, req)),
  select_conversation: (ctx: WorkbenchHostContext, req: SwitchConversationReq) =>
    ctx.sequence(() => switchConversation(ctx, req)),
  delete_conversation: (ctx: WorkbenchHostContext, req: SwitchConversationReq) =>
    ctx.sequence(() => switchConversation(ctx, req)),
  cancel_prompt: async (ctx: WorkbenchHostContext) => {
    await ctx.current?.acp.cancelPrompt();
  },
  reveal_builtin_notices: (ctx: WorkbenchHostContext) => {
    const files = builtinFiles(ctx.agents.resolution().bundledAdaptersDir);
    if (!files || !ctx.options.revealFileInExplorer) throw new Error('无法定位随包第三方许可');
    return ctx.options.revealFileInExplorer(files.notices);
  },
  accept_builtin_disclosure: (ctx: WorkbenchHostContext) => {
    ctx.writeConfig({ ...ctx.preferences, builtinDisclosureAccepted: true });
    ctx.broadcast();
  },
  set_preferred_agent: (ctx: WorkbenchHostContext, req: Req<'set_preferred_agent'>) =>
    ctx.sequence(() => setPreferredAgent(ctx, req)),
  prepare_agent_adapter: prepareAgentAdapter,
};

export const agentAppHandlers = {
  reload_director_skills: (ctx: WorkbenchHostContext) => reloadDirectorSkills(ctx),
  open_skills_directory: (ctx: WorkbenchHostContext) => {
    if (!ctx.options.openPathInExplorer) throw new Error('未配置系统文件管理器');
    const directory = ctx.skills.ensureOverridesDir();
    reloadDirectorSkills(ctx);
    return ctx.options.openPathInExplorer(directory);
  },
  set_agent_permission_mode: (ctx: WorkbenchHostContext, req: Req<'set_agent_permission_mode'>) => {
    ctx.writeConfig({ ...ctx.preferences, agentPermissionMode: req.mode });
    ctx.broadcast();
  },
  refresh_agent_catalog: async (ctx: WorkbenchHostContext, req: Req<'refresh_agent_catalog'>) => {
    const targets = req.agent
      ? [req.agent]
      : ctx.agents.detectedAgents.length > 0
        ? ctx.agents.detectedAgents
        : ctx.preferences.preferredAgent
          ? [ctx.preferences.preferredAgent]
          : [];
    await ctx.agents.probeMissing(targets, true);
  },
};

/** 仅处理用户本次键入的正文，不能从附件、工具回执、导演补充提示或历史回放推导授权。 */
async function prepareMentionedPaths(ctx: WorkbenchHostContext, current: OpenWork, text: string) {
  const { editor, acp } = current;
  const conversationId = editor.log.state.activeConversationId;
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
    if (current.acp !== acp || editor.log.state.activeConversationId !== conversationId) {
      throw new Error('导入期间对话已切换，请重新发送');
    }
    if (editor.repo.work !== before) ctx.broadcast();
  }
}

export const agentWorkHandlers = {
  send_prompt: async (ctx: WorkbenchHostContext, current: OpenWork, req: Req<'send_prompt'>) => {
    const { editor } = current;
    if (req.voiceNote && req.voiceNote.conversationId !== editor.log.state.activeConversationId) {
      throw new Error('对话已切换，请重新录音');
    }
    if (
      editor.log.state.connection.status === 'failed' &&
      !(current.acp instanceof BuiltinDirectorHost)
    ) {
      current.acp = makeAcpHost(ctx, current);
    }
    await prepareMentionedPaths(ctx, current, req.text);
    return current.acp.prompt(req.text, {
      ...(req.selection !== undefined && { selection: req.selection }),
      ...(req.references !== undefined && { references: req.references }),
      ...(req.voiceNote !== undefined && { voiceNote: req.voiceNote }),
      ...(req.skills !== undefined && { skills: req.skills }),
      ...(req.attachments !== undefined && { attachments: req.attachments }),
    });
  },
  permission_response: (
    _ctx: WorkbenchHostContext,
    current: OpenWork,
    req: Req<'permission_response'>,
  ) => current.acp.respondPermission(req.requestId, req.optionId),
  user_request_response: respondToUserCard,
  clarification_response: (
    _ctx: WorkbenchHostContext,
    current: OpenWork,
    req: Req<'clarification_response'>,
  ) => {
    if (!current.acp.respondClarification) throw new Error('当前导演不支持澄清请求');
    current.acp.respondClarification(req.requestId, req.answers);
  },
  steer_prompt: async (ctx: WorkbenchHostContext, current: OpenWork, req: Req<'steer_prompt'>) => {
    if (!current.acp.steer) throw new Error('当前导演不支持插话');
    await prepareMentionedPaths(ctx, current, req.text);
    return current.acp.steer(req.text);
  },
  compact_session: (_ctx: WorkbenchHostContext, current: OpenWork) => {
    if (!current.acp.compactSession) throw new Error('当前导演不支持压缩对话');
    return current.acp.compactSession();
  },
  set_session_config: setSessionConfig,
};
