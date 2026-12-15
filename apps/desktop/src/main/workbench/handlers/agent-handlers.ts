import { agentCacheKey, BUILTIN_DIRECTOR, type PreferredAgent } from '@linetest/contracts';
import { isCodexAgent } from '../../agent/acp/agent-channel-catalog.js';
import { testBuiltinConnection } from '../../agent/builtin/builtin-connection.js';
import { bindBuiltinConfig, builtinFiles } from '../../agent/builtin/builtin-director.js';
import { builtinModel } from '../../agent/builtin/builtin-provider-catalog.js';
import { chooseRequestFiles, respondToUserRequest } from '../../agent/session/user-requests.js';
import { makeAcpHost, rebuildAgentHost, refreshAgentDetection } from '../acp-bridge.js';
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

/** 仅允许在当前已配置厂商的目录内同步切换内置模型，复用既有 Key 且绝不跨厂商修改。 */
function syncBuiltinModel(ctx: WorkbenchHostContext, rawModelValue: string): boolean {
  const saved = ctx.agents.builtinConfig;
  if (!saved) return false;
  const prefix =
    (saved.provider === 'openai_compatible' ? 'linetest-openai_compatible' : saved.provider) + '/';
  if (!rawModelValue.startsWith(prefix)) return false;
  const model = rawModelValue.slice(prefix.length);
  if (!model) return false;
  const next = { ...saved, model };
  try {
    builtinModel(next, ctx.agents.builtinBundle?.catalog);
  } catch {
    return false;
  }
  if (saved.model !== model) {
    ctx.writeConfig({ ...ctx.preferences, builtinDirector: next });
  }
  return true;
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

/** 新建、切换或删除当前对话；切走当前对话时关闭旧会话并按新对话重建宿主。 */
async function switchConversation(
  ctx: WorkbenchHostContext,
  req: SwitchConversationReq,
): Promise<void> {
  const current = ctx.current;
  if (!current) throw new Error('请先打开作品');
  const prevActive = current.editor.log.state.activeConversationId;
  const leavesActive =
    req.type === 'create_conversation' ||
    (req.type === 'select_conversation' && req.conversationId !== prevActive) ||
    (req.type === 'delete_conversation' && req.conversationId === prevActive);
  // 切走当前对话立即中止模型调用；删除其他历史对话不打断当前录音。
  if (leavesActive) ctx.voiceInput?.cancel.abort();
  if (req.type === 'select_conversation' && req.conversationId === prevActive) return;
  if (leavesActive) {
    await current.acp.close();
    current.editor.endPreview();
  }
  if (req.type === 'create_conversation') current.editor.log.createConversation();
  else if (req.type === 'select_conversation')
    current.editor.log.selectConversation(req.conversationId);
  else current.editor.log.deleteConversation(req.conversationId);
  if (!leavesActive) {
    ctx.broadcast();
    return;
  }
  current.editor.refreshPlans();
  rebuildAgentHost(ctx, current);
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
    if (current) rebuildAgentHost(ctx, current, true);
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
      !ctx.preferences.preferredAgent || ctx.preferences.preferredAgent.id === req.agentId;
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

async function saveBuiltinDirector(
  ctx: WorkbenchHostContext,
  req: Req<'save_builtin_director'>,
): Promise<void> {
  const prevProvider = ctx.agents.builtinConfig?.provider;
  const config = bindBuiltinConfig(
    req.config,
    ctx.agents.builtinConfig,
    ctx.agents.builtinBundle?.catalog,
  );
  const opened = ctx.agents.selectedAgent()?.id === 'builtin' ? ctx.current : undefined;
  await opened?.acp.close();
  try {
    if (prevProvider !== config.provider) ctx.agents.clearConfigs(BUILTIN_DIRECTOR);
    ctx.writeConfig({ ...ctx.preferences, builtinDirector: config });
  } finally {
    if (opened) rebuildAgentHost(ctx, opened, true);
    ctx.broadcast();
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
  if (targetAgent.id === BUILTIN_DIRECTOR.id && req.id === 'model') {
    syncBuiltinModel(ctx, req.value);
  } else {
    updateCachedAgentConfig(ctx, targetAgent, req.id, req.value);
  }
  await ctx.dispatch({ type: 'set_preferred_agent', preferredAgent: targetAgent });
}

async function configureActiveBuiltinModel(
  ctx: WorkbenchHostContext,
  current: OpenWork,
  req: Req<'set_session_config'>,
): Promise<void> {
  const { editor, queue } = current;
  if (editor.log.state.connection.status === 'ready') {
    await current.acp.configure(req.id, req.value);
    syncBuiltinModel(ctx, req.value);
    ctx.broadcast();
    return;
  }
  // 尚未建连（例如未确认首次说明或未预热）时，直接更新同厂商默认模型并刷新侧栏显示。
  if (!syncBuiltinModel(ctx, req.value)) throw new Error('无效的会话配置');
  const nextConfigs = ctx.agents.cachedConfigsFor(BUILTIN_DIRECTOR);
  if (nextConfigs) editor.log.configure([...nextConfigs]);
  current.acp = makeAcpHost(ctx, editor, queue);
  ctx.broadcast();
}

async function setSessionConfig(
  ctx: WorkbenchHostContext,
  current: OpenWork,
  req: Req<'set_session_config'>,
): Promise<void> {
  const targetAgent = req.agent;
  const active = ctx.agents.effectiveAgent();
  // 跨通道切换会先写目标缓存，不经过当前 ACP 连接的配置校验。
  const target = targetAgent ?? active;
  if (req.id === 'mode' && target && isCodexAgent(target.id, target.command)) {
    throw new Error('Codex 的只读模式由 Linetest 管理');
  }
  if (targetAgent && (!active || agentCacheKey(targetAgent) !== agentCacheKey(active))) {
    await switchSessionAgentConfig(ctx, targetAgent, req);
    return;
  }
  if (active?.id === BUILTIN_DIRECTOR.id && req.id === 'model') {
    await configureActiveBuiltinModel(ctx, current, req);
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
  return respondToUserRequest({
    host: current,
    config: ctx.speechRecognition.summary(),
    response: req,
    choose: ctx.options.chooseRequestFiles ?? chooseRequestFiles,
    importFiles: async (paths) => {
      // 系统选择框不占用生命周期队列。返回时先检查原作品和对话，再按内容指纹逐个登记。
      assertWorkStillOpen(ctx, current, ctx.shutdown.signal);
      if (current.acp !== acp) throw new Error('请求卡所属会话已切换');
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
  test_builtin_director: (ctx: WorkbenchHostContext, req: Req<'test_builtin_director'>) =>
    testBuiltinConnection(
      bindBuiltinConfig(req.config, ctx.agents.builtinConfig, ctx.agents.builtinBundle?.catalog),
      ctx.agents.builtinBundle,
    ),
  save_builtin_director: (ctx: WorkbenchHostContext, req: Req<'save_builtin_director'>) =>
    ctx.sequence(() => saveBuiltinDirector(ctx, req)),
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

export const agentWorkHandlers = {
  send_prompt: (ctx: WorkbenchHostContext, current: OpenWork, req: Req<'send_prompt'>) => {
    const { editor, queue } = current;
    if (req.voiceNote && req.voiceNote.conversationId !== editor.log.state.activeConversationId) {
      throw new Error('对话已切换，请重新录音');
    }
    if (editor.log.state.connection.status === 'failed') {
      current.acp = makeAcpHost(ctx, editor, queue);
    }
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
  ) => current.acp.interactions.respondClarification(req.requestId, req.answers),
  set_session_config: setSessionConfig,
};
