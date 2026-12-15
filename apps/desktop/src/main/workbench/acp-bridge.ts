import { agentCacheKey, type PreferredAgent, type SessionConfigItem } from '@linetest/contracts';
import { timelineDuration } from '@linetest/core';
import { AcpHostManager } from '../agent/acp/acp-host.js';
import { isMissingPresetAgent } from '../agent/acp/agent-channel-catalog.js';
import { requestFromUser } from '../agent/session/user-requests.js';
import { videoTool, type VideoToolServices } from '../agent/video-tools/video-tools.js';
import {
  listAuthorizedFolders,
  resolveAuthorizedFile,
  scanAuthorizedFolder,
  type WorkEditor,
} from '../domains/work/index.js';
import { AcpPolicy } from '../infra/acp-policy.js';
import type { JobQueue } from '../infra/job-queue.js';
import { unavailableFrames } from '../infra/ports.js';
import { resolveGlobalLibraryDir } from './snapshot.js';
import type { OpenWork, WorkbenchHostContext } from './types.js';
import { createVoiceAligner } from './voice-align.js';

function summarizeMediaPlugins(ctx: WorkbenchHostContext) {
  const all = ctx.pluginHost.summaries();
  const pick = (item: (typeof all)[number]) => ({
    id: item.id,
    name: item.name,
    kind: item.kind as 'media_source' | 'generative_media',
    enabled: item.enabled,
    configured: item.configured,
    tools: [...item.tools],
  });
  return {
    mediaSources: all.filter((item) => item.kind === 'media_source').map(pick),
    generativePlugins: all.filter((item) => item.kind === 'generative_media').map(pick),
  };
}

function resolveGenerativePluginId(
  ctx: WorkbenchHostContext,
  pluginId: string | undefined,
): string {
  const resolvedId =
    pluginId ??
    ctx.pluginHost
      .summaries()
      .find((item) => item.kind === 'generative_media' && item.enabled && item.configured)?.id;
  if (!resolvedId) {
    throw new Error(
      '还没有接入图片生成服务，请用户在「设置 → 扩展能力」里启用并配置图片生成插件。',
    );
  }
  return resolvedId;
}

function buildVideoToolServices(
  ctx: WorkbenchHostContext,
  current: OpenWork,
  editor: WorkEditor,
): VideoToolServices {
  const exportWork = ctx.options.exportWork;
  const ffmpegPath = ctx.preferences.ffmpegPath ?? null;
  return {
    analysis: current.analysis,
    requestFromUser: (reqInput) =>
      requestFromUser(
        current,
        ctx.speechRecognition.summary(),
        reqInput,
        ctx.preferences.builtinDirector?.apiKey,
      ),
    alignLocalVoice: createVoiceAligner(ctx, editor.repo.work, 'director'),
    mediaSession: current.mediaSession,
    ffmpegPath: ffmpegPath ?? undefined,
    skills: ctx.skills,
    speechProfiles: () => ctx.speech.acpProfiles(),
    mediaPlugins: () => summarizeMediaPlugins(ctx),
    authorizedFolders: () =>
      listAuthorizedFolders(editor.repo.directory, resolveGlobalLibraryDir(ctx.preferences)).map(
        (folder) => scanAuthorizedFolder(folder),
      ),
    resolveAuthorizedFile: (folderId, relativePath) =>
      resolveAuthorizedFile(
        editor.repo.directory,
        folderId,
        relativePath,
        resolveGlobalLibraryDir(ctx.preferences),
      ),
    fetchPluginMedia: (pluginId, itemId, jobSignal) =>
      ctx.pluginHost.fetchMedia(
        pluginId,
        itemId,
        AbortSignal.any([jobSignal, current.media.signal]),
      ),
    generatePluginImage: (pluginId, prompt, jobSignal) =>
      ctx.pluginHost.generateMedia(
        resolveGenerativePluginId(ctx, pluginId),
        prompt,
        AbortSignal.any([jobSignal, current.media.signal]),
      ),
    onMediaIngested: () => {
      current.mediaSession.reconcileVideoProxies(true, true);
    },
    speechEngine: () => ctx.speech.engineSummary(),
    narrationOptions: (narrationInput, jobSignal) =>
      ctx.speech.narrationOptions(
        narrationInput,
        AbortSignal.any([jobSignal, current.media.signal]),
      ),
    defaultExportPreset: () => ctx.preferences.defaultExportPreset,
    saveExportSnapshot: (label) => {
      current.snapshots.unshift(editor.repo.saveSnapshot(label));
      ctx.broadcast();
    },
    ...(exportWork && {
      exportWork: (targetWork, workDirectory, preset, extraOptions) =>
        exportWork(targetWork, workDirectory, preset, {
          ffmpegPath,
          ...extraOptions,
        }),
    }),
  };
}

/** 构造绑定到指定作品与任务队列的 ACP 宿主实例。 */
export function makeAcpHost(
  ctx: WorkbenchHostContext,
  editor: WorkEditor,
  queue: JobQueue,
): AcpHostManager {
  const directory = editor.repo.directory;
  return new AcpHostManager({
    directory,
    preferredAgent: ctx.agents.selectedAgent(),
    configDir: ctx.config.configDir,
    ...(ctx.preferences.builtinDirector && {
      builtinDirector: ctx.preferences.builtinDirector,
    }),
    builtinDisclosureAccepted: () => Boolean(ctx.preferences.builtinDisclosureAccepted),
    agentResolution: ctx.agents.resolution(),
    permissionMode: () => ctx.preferences.agentPermissionMode,
    redactSecrets: (value) => ctx.pluginHost.redactSecrets(value),
    log: editor.log,
    referenceSource: () => {
      if (ctx.current?.editor !== editor) throw new Error('作品已关闭');
      const view = editor.view();
      return {
        ...view,
        conversationId: editor.log.state.activeConversationId,
        ...(view.status === 'preview' && {
          previewId: view.cardId ?? view.planId,
          baseDurationTicks: timelineDuration(editor.domain.resolve(editor.repo.work)),
        }),
        analysis: ctx.current.analysis,
        addAnnotation: (annotation) => editor.command({ type: 'add_annotation', annotation }),
      };
    },
    skills: ctx.skills,
    policy: new AcpPolicy(directory, ctx.options.authorizedSources?.(directory), ctx.config.path),
    cachedConfigs: (agent) => ctx.agents.cachedConfigsFor(agent),
    onConfigs: (agent, options) => ctx.agents.saveConfigs(agent, options),
    pluginTools: () => ctx.pluginHost.listAgentTools(),
    ...(ctx.options.bridgeEntry ? { bridgeEntry: ctx.options.bridgeEntry } : {}),
    tool: (name, input, signal) => {
      if (ctx.current?.editor !== editor) throw new Error('作品已关闭');
      return videoTool({
        editor,
        queue,
        frames: ctx.options.frames ?? unavailableFrames,
        name,
        input,
        request: signal,
        services: buildVideoToolServices(ctx, ctx.current, editor),
      });
    },
    staged: (path, selection) => editor.staged(path, selection?.clipId),
  });
}

/** 仅在启用自动预热时，先用本机缓存秒显上次模型配置，再在后台建立 ACP 会话。 */
export function hydrateAndWarmup(ctx: WorkbenchHostContext, opened: OpenWork): void {
  if (!ctx.options.autoConnectAgent) return;
  if (
    ctx.agents.selectedAgent()?.id === 'builtin' &&
    (!ctx.agents.builtinConfig?.apiKey || !ctx.preferences.builtinDisclosureAccepted)
  ) {
    return;
  }
  if (opened.editor.log.state.configOptions.length === 0) {
    const target = ctx.agents.effectiveAgent();
    const cached = target ? ctx.agents.cachedConfigsFor(target) : undefined;
    if (cached?.length) {
      opened.editor.log.configure(cached.map((item) => ({ ...item, options: [...item.options] })));
    }
  }
  void opened.acp.warmup();
}

/** 以当前通道偏好重建作品的 ACP 宿主（旧宿主须已关闭）；消息与待审卡保留在原编辑器。 */
export function rebuildAgentHost(
  ctx: WorkbenchHostContext,
  opened: OpenWork,
  resetFailedConnection = false,
): void {
  opened.acp = makeAcpHost(ctx, opened.editor, opened.queue);
  if (resetFailedConnection && opened.editor.log.state.connection.status === 'failed') {
    opened.editor.log.connect({ status: 'disconnected' });
  }
  hydrateAndWarmup(ctx, opened);
}

/** 后台拿到当前通道的新目录且会话尚未连接时，先用它填充配置栏。 */
export function applyRefreshedCatalog(
  ctx: WorkbenchHostContext,
  agent: PreferredAgent,
  configs: SessionConfigItem[],
): void {
  const active = ctx.agents.effectiveAgent();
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
