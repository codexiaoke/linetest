import { timelineDuration } from '@linetest/core';
import {
  BuiltinDirectorToolSchemas,
  type SubagentReadOnlyVideoToolName,
  type WorkAnnotation,
  type VideoToolName,
} from '@linetest/contracts';
import { normalizeDirectorToolInput, type DirectorWorkPort } from '../agent/runtime/index.js';
import { resolveTurnReferences } from '../agent/session/prompt-references.js';
import { requestFromUser } from '../agent/session/user-requests.js';
import { videoTool, type VideoToolServices } from '../agent/video-tools/video-tools.js';
import {
  listAuthorizedFolders,
  resolveAuthorizedFile,
  scanAuthorizedFolder,
  type WorkEditor,
} from '../domains/work/index.js';
import { awaitWithAbort } from '../infra/abort.js';
import { unavailableFrames } from '../infra/ports.js';
import { createOrchestratorServices } from './collaboration/assistant-tasks.js';
import { ensureTemplatesLoaded } from './handlers/template-handlers.js';
import { resolveGlobalLibraryDir } from './snapshot.js';
import type { OpenWork, WorkbenchHostContext } from './types.js';
import { createVoiceAligner } from './voice-align.js';
import { scheduledExport } from './work-resources.js';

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

function buildMediaAndSpeechServices(
  ctx: WorkbenchHostContext,
  current: OpenWork,
  editor: WorkEditor,
) {
  const dir = editor.repo.directory;
  const libDir = () => resolveGlobalLibraryDir(ctx.preferences);
  const abortWith = (sig: AbortSignal) => AbortSignal.any([sig, current.media.signal]);
  return {
    analysis: current.analysis,
    alignLocalVoice: createVoiceAligner(ctx, editor.repo.work, 'director'),
    mediaSession: current.mediaSession,
    skills: ctx.skills,
    speechProfiles: () => ctx.speech.acpProfiles(),
    mediaPlugins: () => summarizeMediaPlugins(ctx),
    authorizedFolders: () => listAuthorizedFolders(dir, libDir()).map(scanAuthorizedFolder),
    resolveAuthorizedFile: (folderId: string, relativePath: string) =>
      resolveAuthorizedFile(dir, folderId, relativePath, libDir()),
    fetchPluginMedia: (pluginId: string, itemId: string, sig: AbortSignal) =>
      ctx.pluginHost.fetchMedia(pluginId, itemId, abortWith(sig)),
    generatePluginImage: (pluginId: string | undefined, prompt: string, sig: AbortSignal) =>
      ctx.pluginHost.generateMedia(
        resolveGenerativePluginId(ctx, pluginId),
        prompt,
        abortWith(sig),
      ),
    onMediaIngested: () => current.mediaSession.reconcileVideoProxies(true, true),
    speechEngine: () => ctx.speech.engineSummary(),
    narrationOptions: (
      narrationInput: Parameters<WorkbenchHostContext['speech']['narrationOptions']>[0],
      sig: AbortSignal,
    ) => ctx.speech.narrationOptions(narrationInput, abortWith(sig)),
    defaultExportPreset: () => ctx.preferences.defaultExportPreset,
    saveExportSnapshot: (label: string) => {
      current.snapshots.unshift(editor.repo.saveSnapshot(label));
      ctx.broadcast();
    },
  };
}

function buildVideoToolServices(
  ctx: WorkbenchHostContext,
  current: OpenWork,
  opts: {
    editor: WorkEditor;
    conversationId?: string | undefined;
    allowOrchestrator?: boolean;
    exposeLocalPaths?: boolean | undefined;
  },
): VideoToolServices {
  const { editor, conversationId, allowOrchestrator = true, exposeLocalPaths = false } = opts;
  const exportWork = scheduledExport(ctx, current);
  const ffmpegPath = ctx.preferences.ffmpegPath ?? null;
  const activeConversationId = conversationId ?? editor.log.state.activeConversationId;
  return {
    isCourseEpisode: current.episodeId !== undefined,
    exposeLocalPaths,
    templates: {
      search: (input) => ctx.templates.search(input),
      inspect: ({ kind, id }) => ctx.templates.inspect(kind, id),
      resolveComponent: (id) => ctx.templates.resolveComponent(id),
      resolveStyleKit: (id) => ctx.templates.resolveStyleKit(id),
      materializeComponent: (input) => ctx.templates.materializeComponent(input),
    },
    ...(allowOrchestrator && activeConversationId
      ? {
          orchestrator: createOrchestratorServices(
            ctx,
            current,
            activeConversationId,
            (name, input, signal, childLocalPaths) =>
              executeReadOnlySubagentTool(ctx, current, {
                name,
                input,
                signal,
                conversationId: activeConversationId,
                exposeLocalPaths: childLocalPaths,
              }),
          ),
        }
      : {}),
    requestFromUser: (reqInput) =>
      requestFromUser(current, ctx.speechRecognition.summary(), reqInput, {
        redact: ctx.redact,
        conversationId,
      }),
    ffmpegPath: ffmpegPath ?? undefined,
    ...buildMediaAndSpeechServices(ctx, current, editor),
    ...(exportWork && {
      exportWork: (targetWork, workDirectory, preset, extraOptions) =>
        exportWork(targetWork, workDirectory, preset, { ffmpegPath, ...extraOptions }),
    }),
  };
}

function assertLive(ctx: WorkbenchHostContext, work: OpenWork) {
  if (ctx.closed || work.disposed) throw new Error('作品已关闭');
}

/** 切换后不借用另一条对话的试看投影或分析缓存。 */
export function referenceSource(
  ctx: WorkbenchHostContext,
  work: OpenWork,
  id = work.editor.log.state.activeConversationId,
) {
  assertLive(ctx, work);
  const { editor, analysis } = work;
  const view =
    id === editor.log.state.activeConversationId
      ? editor.view()
      : {
          status: 'base' as const,
          work: editor.repo.work,
          timeline: editor.domain.resolve(editor.repo.work),
        };
  return {
    ...view,
    conversationId: id,
    analysis,
    templates: ctx.templates,
    redactionKey: ctx.redact,
    ...(view.status === 'preview' && {
      previewId: view.cardId ?? view.planId,
      baseDurationTicks: timelineDuration(editor.domain.resolve(editor.repo.work)),
    }),
    addAnnotation: (annotation: WorkAnnotation) =>
      editor.command({ type: 'add_annotation', annotation }),
  };
}

/** 修改卡流程同步读取 log.state 并调用 log.add。只替换这两个入口，不切换界面；
 * 异步制卡恢复时仍由同一编辑器管理撤销栈、版本和写锁，后台消息从 SQLite 读取。 */
function conversationEditor(editor: WorkEditor, id: string) {
  const { log, repo } = editor;
  const add: typeof log.add = (role, item, persist) =>
    log.addToConversation(id, role, item, persist);
  const scopedLog = new Proxy(log, {
    get(target, key, receiver) {
      if (key === 'add') return add;
      if (key === 'state' && target.state.activeConversationId !== id) {
        if (!target.state.conversations.some((c) => c.id === id)) throw new Error('请求对话已删除');
        return { ...target.state, activeConversationId: id, messages: repo.index.messages(id) };
      }
      return Reflect.get(target, key, receiver);
    },
  });
  return new Proxy(editor, {
    get(target, key, receiver) {
      if (key === 'log') return scopedLog;
      return Reflect.get(target, key, receiver);
    },
  });
}

interface VideoToolCallRequest<Name extends VideoToolName = VideoToolName> {
  readonly name: Name;
  readonly input: unknown;
  readonly signal: AbortSignal;
  readonly conversationId?: string | undefined;
  readonly exposeLocalPaths?: boolean | undefined;
}

async function runScheduledVideoTool(
  ctx: WorkbenchHostContext,
  work: OpenWork,
  opts: VideoToolCallRequest & { allowOrchestrator: boolean },
) {
  assertLive(ctx, work);
  const { name, input, signal, conversationId, allowOrchestrator, exposeLocalPaths } = opts;
  const request = AbortSignal.any([signal, work.media.signal]);
  if (['inspect_work', 'write_scene', 'edit_timeline'].includes(name)) {
    await awaitWithAbort(ensureTemplatesLoaded(ctx), request);
    assertLive(ctx, work);
  }
  const editor = conversationId ? conversationEditor(work.editor, conversationId) : work.editor;
  const activeConversationId = conversationId ?? work.editor.log.state.activeConversationId;
  const normalizedInput =
    allowOrchestrator && activeConversationId
      ? normalizeDirectorToolInput(name, input, {
          permissionMode: ctx.creativeGuides.permission(
            editor.repo.work.templateContext?.guide,
            ctx.preferences.agentPermissionMode,
          ),
          log: work.editor.log,
          conversationId: activeConversationId,
        }).input
      : input;
  const run = () =>
    videoTool({
      editor,
      queue: work.queue,
      frames: ctx.options.frames ?? unavailableFrames,
      name,
      input: normalizedInput,
      request,
      services: buildVideoToolServices(ctx, work, {
        editor,
        conversationId,
        allowOrchestrator,
        exposeLocalPaths,
      }),
    });
  if (name !== 'preview_canvas' && name !== 'inspect_media') return run();
  return ctx.scheduler.run(
    name === 'preview_canvas' ? 'offscreen' : 'analysis',
    ctx.pool.get(work.workDirectory) ? 'background' : 'foreground',
    request,
    run,
  );
}

/** 子智能体只读作品检查入口：不开放编排或任何写入工具，复用与主导演一致的模板与分析服务。 */
export function executeReadOnlySubagentTool(
  ctx: WorkbenchHostContext,
  work: OpenWork,
  call: VideoToolCallRequest<SubagentReadOnlyVideoToolName>,
) {
  return runScheduledVideoTool(ctx, work, { ...call, allowOrchestrator: false });
}

/** 首轮提案和检索等待同一次目录加载，等待期间不能丢失作品或请求的取消信号。 */
export function executeVideoTool(
  ctx: WorkbenchHostContext,
  work: OpenWork,
  call: VideoToolCallRequest,
) {
  return runScheduledVideoTool(ctx, work, { ...call, allowOrchestrator: true });
}

/** 只记录稳定的正式作品状态，不混入播放头、时钟、媒体路径或聊天正文。 */
function workDigest({ repo }: WorkEditor) {
  const { aspectRatio, tracks } = repo.work;
  return JSON.stringify({
    aspectRatio,
    tracks: tracks.map(({ id, title, clips }) => ({
      id,
      title,
      clips: clips.map(({ id, title }) => ({ id, title })),
    })),
    locks: tracks.flatMap((track) =>
      track.clips
        .filter((c) => c.locks.locked || c.locks.elementIds.length)
        .map((c) => ({ clipId: c.id, ...c.locks })),
    ),
    cards: repo.index.pendingCards().map(({ cardId, status }) => ({ cardId, status })),
  });
}

/** 仅暴露已启用且无需另行授权的插件工具，与外部 ACP 工具桥保持相同权限边界。 */
export function directorWorkPort(ctx: WorkbenchHostContext, work: OpenWork): DirectorWorkPort {
  const { editor } = work;
  const {
    log,
    repo: { index },
  } = editor;
  const plugins = () =>
    ctx.pluginHost.listAgentTools().filter((tool) => !tool.requiresConfirmation);
  return {
    workDirectory: work.workDirectory,
    log,
    skills: ctx.skills,
    getActiveConversationId: () => log.state.activeConversationId,
    getPermissionMode: () =>
      ctx.creativeGuides.permission(
        editor.repo.work.templateContext?.guide,
        ctx.preferences.agentPermissionMode,
      ),
    creativeGuide: () => editor.repo.work.templateContext?.guide,
    getWebResearchConfig: () => ctx.preferences.webResearch,
    isDisclosureAccepted: () => Boolean(ctx.preferences.builtinDisclosureAccepted),
    getWorkStateDigest: () => workDigest(editor),
    readTranscript: (id) => index.getAgentTranscript(id),
    saveTranscript: (record) => index.saveAgentTranscript(record),
    deleteTranscript: (id) => index.deleteAgentTranscript(id),
    resolveTurnReferences: (refs, text, target, id) =>
      resolveTurnReferences(referenceSource(ctx, work, id), refs, text, target),
    executeVideoTool: async (name, input, signal, conversationId) => {
      const beforeWork = editor.repo.work;
      const result = await executeVideoTool(ctx, work, { name, input, signal, conversationId });
      if (conversationId !== log.state.activeConversationId) {
        // 后台对话（如自动接受模式）修改了正式作品时，同步刷新前台对话的待审卡与后台摘要。
        if (editor.repo.work !== beforeWork) editor.refreshPlans();
        ctx.pool.refresh(work, undefined, true);
        ctx.broadcast();
      }
      return result;
    },
    executeWebTool: (name, input, signal) => {
      assertLive(ctx, work);
      return name === 'web_search'
        ? ctx.webResearch.search(BuiltinDirectorToolSchemas.web_search.input.parse(input), signal)
        : ctx.webResearch.fetch(BuiltinDirectorToolSchemas.web_fetch.input.parse(input), signal);
    },
    listPluginTools: plugins,
    executePluginTool: async (name, input, signal) => {
      assertLive(ctx, work);
      const tool = plugins().find((t) => t.name === name);
      if (!tool) throw new Error('插件工具未启用');
      return tool.invoke(input, { signal });
    },
    hasPendingBlockingClarification: (id) =>
      index
        .messages(id)
        .some((m) =>
          m.items.some((item) => item.kind === 'clarification' && item.status === 'pending'),
        ),
    redactExtraSecrets: (text) => ctx.pluginHost.redactSecrets(text),
  };
}
