import { MacCaptureHost, nativeCaptureRunner } from '../domains/capture/index.js';
import {
  AssetAnalysisService,
  WorkMediaSession,
  type WorkMediaSessionDeps,
} from '../domains/media/index.js';
import { withNarrationDrafts } from '../domains/speech/index.js';
import { SessionLog, WorkEditor, WorkRepository } from '../domains/work/index.js';
import { JobQueue } from '../infra/job-queue.js';
import { coreDomain } from '../infra/ports.js';
import { makeAcpHost } from './acp-bridge.js';
import { notifyWork } from './work-resources.js';
import type { OpenWork, WorkbenchHostContext } from './types.js';

function buildMediaSessionDeps(ctx: WorkbenchHostContext): WorkMediaSessionDeps {
  return {
    ...(ctx.options.ensureVideoProxy && { ensureVideoProxy: ctx.options.ensureVideoProxy }),
    ...(ctx.options.readReadyVideoProxy && {
      readReadyVideoProxy: ctx.options.readReadyVideoProxy,
    }),
    ...(ctx.options.hashFileHandle && { hashFileHandle: ctx.options.hashFileHandle }),
    ...(ctx.options.hashProxyFileHandle && {
      hashProxyFileHandle: ctx.options.hashProxyFileHandle,
    }),
    ...(ctx.options.openProxyFileForRead && {
      openProxyFileForRead: ctx.options.openProxyFileForRead,
    }),
  };
}

function buildWorkEditor(
  ctx: WorkbenchHostContext,
  repo: WorkRepository,
  onEditorChanged: () => void,
  onSessionChanged: () => void,
): WorkEditor {
  const domain = ctx.options.domain ?? coreDomain;
  const makeEditor =
    ctx.options.createWorkEditor ??
    ((...args: ConstructorParameters<typeof WorkEditor>) => new WorkEditor(...args));
  return makeEditor({
    repo,
    log: new SessionLog(repo.index, onSessionChanged, onEditorChanged),
    domain: withNarrationDrafts(domain, repo.directory),
    changed: onEditorChanged,
    shouldAutoAccept: () =>
      ctx.creativeGuides.permission(
        repo.work.templateContext?.guide,
        ctx.preferences.agentPermissionMode,
      ) !== 'approval_required',
    speechProfile: (profileId) =>
      ctx.speech.narrationOptions({ profileId }, ctx.shutdown.signal).options.profile,
  });
}

export function recordRecentWork(ctx: WorkbenchHostContext, repo: WorkRepository): void {
  ctx.writeConfig({
    ...ctx.preferences,
    // 最近作品不设条数上限，按路径去重并置顶，欢迎页按可见范围加载封面。
    recentWorks: [
      {
        path: repo.directory,
        title: repo.work.metadata.title,
        aspectRatio: repo.work.aspectRatio,
        updatedAt: new Date().toISOString(),
      },
      ...ctx.preferences.recentWorks.filter((r) => r.path !== repo.directory),
    ],
  });
}

/** 改名不算重新访问。只更新正式作品对应的现有条目，保留访问时间和位置。 */
export function syncRecentTitle(ctx: WorkbenchHostContext, work: OpenWork) {
  const { recentWorks } = ctx.preferences;
  const index = recentWorks.findIndex((item) => item.path === work.workDirectory);
  const entry = recentWorks[index];
  if (!entry || entry.title === work.title) return;
  try {
    ctx.writeConfig({
      ...ctx.preferences,
      recentWorks: recentWorks.with(index, { ...entry, title: work.title }),
    });
  } catch {
    // 作品和撤销记录已提交，偏好写入失败不能让调用方误以为改名失败而重复提交。
    console.warn('最近作品标题更新失败');
  }
}

export function assembleOpenWork(ctx: WorkbenchHostContext, repo: WorkRepository): OpenWork {
  let work: OpenWork | undefined = undefined;
  const onEditorChanged = () => {
    if (!work || work.disposed || ctx.closed) return;
    syncRecentTitle(ctx, work);
    work.mediaSession.reconcileVideoProxies(false);
    work.analysis.reconcile(repo.work.assets);
    notifyWork(ctx, work);
  };
  // 纯会话更新仍需同步后台摘要和防休眠状态，不能触发素材对账。
  const onSessionChanged = () => {
    if (work) notifyWork(ctx, work);
  };
  const createdEditor = buildWorkEditor(ctx, repo, onEditorChanged, onSessionChanged);
  const queue = new JobQueue();
  queue.subscribe((job) => {
    repo.index.saveJob(job);
    if (work) notifyWork(ctx, work, job);
  });
  let acp: OpenWork['acp'];
  const snapshots = repo.listSnapshots();
  createdEditor.refreshPlans();
  createdEditor.view();

  const capture = new MacCaptureHost(
    createdEditor,
    ctx.options.captureRunner ?? nativeCaptureRunner,
    ctx.broadcast,
  );
  const media = new AbortController();
  const mediaSession: WorkMediaSession = new WorkMediaSession({
    editor: createdEditor,
    signal: media.signal,
    isActive: () => !ctx.closed && work?.disposed === false,
    broadcast: ctx.broadcast,
    ffmpegPath: () => ctx.preferences.ffmpegPath,
    deps: buildMediaSessionDeps(ctx),
  });
  work = {
    editor: createdEditor,
    selectedAgent: ctx.agents.selectedAgent(),
    disposed: false,
    workDirectory: repo.directory,
    get workId() {
      return repo.work.metadata.id;
    },
    get title() {
      return repo.work.metadata.title;
    },
    exports: new Set(),
    get acp() {
      return acp;
    },
    set acp(next) {
      acp = next;
    },
    queue,
    snapshots,
    capture,
    media,
    mediaSession,
    pickingRequests: new Set(),
    analysis: new AssetAnalysisService({
      globalCache: ctx.analysisCache,
      mediaSession,
      directory: repo.directory,
      signal: media.signal,
      recognition: ctx.speechRecognition,
      dictionary: () => repo.work.pronunciationDict,
      ffmpegPath: () => ctx.preferences.ffmpegPath,
      waitForProxies: (signal) => mediaSession.waitForVideoProxies(signal),
      changed: ctx.broadcast,
      ...(ctx.options.describeVisual && { describeVisual: ctx.options.describeVisual }),
    }),
  };
  acp = makeAcpHost(ctx, work);
  return work;
}
