import { agentCacheKey, type PreferredAgent, type SessionConfigItem } from '@linetest/contracts';
import { AcpHostManager } from '../agent/acp/acp-host.js';
import { isMissingPresetAgent } from '../agent/acp/agent-channel-catalog.js';
import { BuiltinDirectorHost } from '../agent/builtin/engine/index.js';
import { BuiltinWorkerHost } from '../agent/builtin/worker-host.js';
import type { DirectorRuntime } from '../agent/runtime/index.js';
import { AcpPolicy } from '../infra/acp-policy.js';
import { directorWorkPort, referenceSource, executeVideoTool } from './director-work-port.js';
import type { OpenWork, WorkbenchHostContext } from './types.js';

/** 用户手动选择的通道随作品驻留；自动探测的通道仍从可用列表中取首项。 */
export function workAgent(ctx: WorkbenchHostContext, work: OpenWork) {
  return work.selectedAgent ?? ctx.agents.detectedAgents[0] ?? null;
}

/** 内置通道只启动随包进程，外部 ACP 宿主不接收模型凭据。 */
export function makeAcpHost(ctx: WorkbenchHostContext, work: OpenWork): DirectorRuntime {
  const { editor, workDirectory: directory } = work;
  if (workAgent(ctx, work)?.id === 'builtin') {
    const bundle = ctx.agents.builtinBundle;
    const { builtinProviders, builtinRouting, builtinDirector } = ctx.preferences;
    return new BuiltinDirectorHost(directorWorkPort(ctx, work), {
      builtinProviders,
      builtinRouting,
      builtinDirector,
      ...(bundle && { catalog: bundle.catalog }),
      createWorker:
        ctx.options.createBuiltinWorker ??
        ((onStateChange) => {
          if (!bundle) throw new Error('内置导演随包文件缺失，请重新安装 Linetest');
          return new BuiltinWorkerHost({ entryPath: bundle.entryPath, onStateChange });
        }),
    });
  }
  return new AcpHostManager({
    directory,
    preferredAgent: work.selectedAgent,
    agentResolution: ctx.agents.resolution(),
    permissionMode: () =>
      ctx.creativeGuides.permission(
        editor.repo.work.templateContext?.guide,
        ctx.preferences.agentPermissionMode,
      ),
    creativeGuide: () => editor.repo.work.templateContext?.guide,
    redactSecrets: ctx.redact,
    log: editor.log,
    referenceSource: () => referenceSource(ctx, work),
    skills: ctx.skills,
    policy: new AcpPolicy(directory, ctx.options.authorizedSources?.(directory), ctx.config.path),
    cachedConfigs: (agent) => ctx.agents.cachedConfigsFor(agent),
    onConfigs: (agent, options) => ctx.agents.saveConfigs(agent, options),
    pluginTools: () => ctx.pluginHost.listAgentTools(),
    ...(ctx.options.bridgeEntry ? { bridgeEntry: ctx.options.bridgeEntry } : {}),
    tool: (name, input, signal) => executeVideoTool(ctx, work, { name, input, signal }),
    staged: (path, selection) => {
      if (work.disposed || ctx.closed) return;
      editor.staged(path, selection?.clipId);
    },
  });
}

/** 仅在启用自动预热时，先用本机缓存秒显上次模型配置，再在后台建立 ACP 会话。 */
export function hydrateAndWarmup(ctx: WorkbenchHostContext, opened: OpenWork): void {
  if (opened.acp instanceof BuiltinDirectorHost) {
    opened.acp.refreshConfigs();
    if (!ctx.preferences.builtinDisclosureAccepted || !ctx.agents.builtinBundle) return;
  }
  if (!ctx.options.autoConnectAgent) return;
  if (opened.editor.log.state.configOptions.length === 0) {
    const target = workAgent(ctx, opened);
    const cached = target ? ctx.agents.cachedConfigsFor(target) : undefined;
    if (cached?.length) {
      opened.editor.log.configure(cached.map((item) => ({ ...item, options: [...item.options] })));
    }
  }
  void opened.acp.warmup().catch(() => {
    /* 失败状态由导演写入会话。 */
  });
}

/** 以当前通道偏好重建作品的 ACP 宿主（旧宿主须已关闭）；消息与待审卡保留在原编辑器。 */
export function rebuildAgentHost(
  ctx: WorkbenchHostContext,
  opened: OpenWork,
  resetFailedConnection = false,
  warmup = true,
): void {
  opened.acp = makeAcpHost(ctx, opened);
  if (resetFailedConnection && opened.editor.log.state.connection.status === 'failed') {
    opened.editor.log.connect({ status: 'disconnected' });
  }
  if (warmup) hydrateAndWarmup(ctx, opened);
  else if (opened.acp instanceof BuiltinDirectorHost) opened.acp.refreshConfigs();
}

/** 后台拿到当前通道的新目录且会话尚未连接时，先用它填充配置栏。 */
export function applyRefreshedCatalog(
  ctx: WorkbenchHostContext,
  agent: PreferredAgent,
  configs: SessionConfigItem[],
): void {
  const active = ctx.current && workAgent(ctx, ctx.current);
  if (
    ctx.current &&
    active &&
    agentCacheKey(active) === agentCacheKey(agent) &&
    ctx.current.editor.log.state.connection.status !== 'ready'
  ) {
    ctx.current.editor.log.configure(configs);
  }
}

/** 刷新本机 CLI 与 ACP 适配器探测结果，同步更新缓存并按需触发后台预热与目录拉取。 */
export async function refreshAgentDetection(ctx: WorkbenchHostContext): Promise<void> {
  const previousSelection = ctx.agents.selectedAgent();
  const found = await ctx.agents.detect();
  if (!found) return;
  const missingPreset = isMissingPresetAgent(ctx.preferences.preferredAgent, found);
  if (missingPreset || previousSelection?.id !== ctx.agents.selectedAgent()?.id) {
    // 上次选中的预设通道在本机不存在时，自动回落为按本机已装通道探测。
    if (missingPreset) ctx.writeConfig({ ...ctx.preferences, preferredAgent: null });
    if (ctx.current) {
      const opened = ctx.current;
      void ctx.sequence(async () => {
        if (ctx.current !== opened) return;
        await opened.acp.close();
        opened.selectedAgent = ctx.agents.selectedAgent();
        rebuildAgentHost(ctx, opened);
      });
    }
  } else if (ctx.current && ctx.options.autoConnectAgent) {
    hydrateAndWarmup(ctx, ctx.current);
  }
  if (ctx.options.autoConnectAgent) {
    void ctx.agents.probeMissing(found);
  }
  ctx.broadcast();
}
