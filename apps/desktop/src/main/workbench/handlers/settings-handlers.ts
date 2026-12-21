import {
  AbsolutePathSchema,
  SafeExternalUrlSchema,
  SafeHttpsUrlSchema,
  type AppUpdateState,
} from '@linetest/contracts';
import { OPENAI_SPEECH_PLUGIN_ID } from '../../domains/plugins/index.js';
import { isTemporaryLocation } from '../../infra/config/projects-directory.js';
import { rebuildAgentHost } from '../acp-bridge.js';
import { startEnvironmentPreflight } from '../preflight-service.js';
import { authorizeCoverDirectory } from '../queries.js';
import type { HostRequest, WorkbenchHostContext } from '../types.js';
import { saveSpeechRecognitionConfig } from '../voice-align.js';
import { localModelsHandlers } from './local-models-handlers.js';

type ConfigurePluginReq = Extract<HostRequest, { type: 'configure_plugin' }>;
type SetDesktopPrefsReq = Extract<HostRequest, { type: 'set_desktop_prefs' }>;
type RefreshCacheReq = Extract<HostRequest, { type: 'refresh_analysis_cache' }>;
type ClearCacheReq = Extract<HostRequest, { type: 'clear_analysis_cache' }>;
type OpenUpdateDownloadReq = Extract<HostRequest, { type: 'open_update_download' }>;
type OpenExternalUrlReq = Extract<HostRequest, { type: 'open_external_url' }>;
type SetExportLoudnessReq = Extract<HostRequest, { type: 'set_export_loudness' }>;
type SetFfmpegPathReq = Extract<HostRequest, { type: 'set_ffmpeg_path' }>;
type SetUiThemeReq = Extract<HostRequest, { type: 'set_ui_theme' }>;
type RemoveRecentWorkReq = Extract<HostRequest, { type: 'remove_recent_work' }>;
type SetProjectCoverReq = Extract<HostRequest, { type: 'set_project_cover' }>;
type ClearProjectCoverReq = Extract<HostRequest, { type: 'clear_project_cover' }>;

/** 取消在途更新检查并重置为空闲状态，确保旧结果无法覆盖新配置。 */
export function invalidateUpdateCheck(ctx: WorkbenchHostContext): void {
  ctx.updateEpoch++;
  ctx.updateCheck?.abort();
  ctx.updateCheck = undefined;
  ctx.updateState = { status: 'idle' };
}

async function checkForUpdates(ctx: WorkbenchHostContext): Promise<void> {
  const epoch = ctx.updateEpoch;
  const { signal } = (ctx.updateCheck ??= new AbortController());
  const checkedAt = new Date().toISOString();
  const checking: AppUpdateState = { status: 'checking', checkedAt };
  ctx.updateState = checking;
  ctx.broadcast();
  let result: AppUpdateState;
  try {
    result = await ctx.updateService.checkForUpdates(ctx.preferences.desktopPrefs.updates, signal);
  } catch {
    result = { status: 'error', checkedAt, message: '检查更新失败' };
  }
  // 切换更新源、渠道或退出后，旧结果不得重新取得发布链接的打开权限。
  if (epoch !== ctx.updateEpoch || signal.aborted || ctx.updateState !== checking) return;
  ctx.updateCheck = undefined;
  ctx.updateState = result;
  ctx.broadcast();
}

/** 插件工具集合变化且已有打开作品时，重建会话使新工具即刻挂载到内置 stdio 桥。 */
async function configurePlugin(ctx: WorkbenchHostContext, req: ConfigurePluginReq): Promise<void> {
  if (req.pluginId === OPENAI_SPEECH_PLUGIN_ID) {
    saveSpeechRecognitionConfig(ctx, ctx.preferences.speechRecognition, req);
    return;
  }
  const prevTools = ctx.pluginHost
    .listAgentTools()
    .map((t) => t.name)
    .join(',');
  const nextPlugins = ctx.pluginHost.mergeSettings(req.pluginId, req.enabled, req.settings);
  ctx.writeConfig({ ...ctx.preferences, plugins: nextPlugins });
  ctx.pluginHost.reload(nextPlugins);
  const nextTools = ctx.pluginHost
    .listAgentTools()
    .map((t) => t.name)
    .join(',');
  if (ctx.current && prevTools !== nextTools) {
    const opened = ctx.current;
    await opened.acp.close();
    rebuildAgentHost(ctx, opened);
  }
  ctx.broadcast();
}

async function handleAnalysisCache(
  ctx: WorkbenchHostContext,
  req: RefreshCacheReq | ClearCacheReq,
): Promise<void> {
  const previous = ctx.analysisCache.bytes;
  try {
    if (req.type === 'clear_analysis_cache') await ctx.analysisCache.clear();
    else await ctx.analysisCache.refresh();
  } catch {
    throw new Error('无法访问分析缓存，请检查本机目录权限');
  }
  // 重进设置时仍重新扫描，但用量未变时不必把整部作品重新投影、序列化并发送到窗口。
  if (req.type === 'clear_analysis_cache' || previous !== ctx.analysisCache.bytes) ctx.broadcast();
}

/** 切换与偏好写盘串行执行。任一会话或写盘失败，都要恢复旧线路再向界面报错。 */
async function saveDesktopPrefs(ctx: WorkbenchHostContext, { desktopPrefs }: SetDesktopPrefsReq) {
  const previous = ctx.preferences.desktopPrefs;
  const changed = previous.useSystemProxy !== desktopPrefs.useSystemProxy;
  const apply = changed && ctx.options.setSystemProxy;
  try {
    if (apply) await apply(desktopPrefs.useSystemProxy);
    ctx.writeConfig({ ...ctx.preferences, desktopPrefs });
  } catch (error) {
    if (apply) await apply(previous.useSystemProxy);
    throw error;
  }
  if (
    changed ||
    previous.updates.feedUrl !== desktopPrefs.updates.feedUrl ||
    previous.updates.channel !== desktopPrefs.updates.channel
  ) {
    invalidateUpdateCheck(ctx);
  }
  ctx.broadcast();
}

export const settingsLifecycleHandlers = {
  set_desktop_prefs: (ctx: WorkbenchHostContext, req: SetDesktopPrefsReq) =>
    ctx.sequence(() => saveDesktopPrefs(ctx, req)),
  configure_plugin: (ctx: WorkbenchHostContext, req: ConfigurePluginReq) =>
    ctx.sequence(() => configurePlugin(ctx, req)),
};

export const settingsAppHandlers = {
  ...localModelsHandlers,
  run_environment_preflight: async (ctx: WorkbenchHostContext) => {
    if (ctx.closed) return;
    await startEnvironmentPreflight(ctx, 'manual');
  },
  complete_onboarding: (ctx: WorkbenchHostContext) => {
    if (ctx.preferences.onboardingCompletedAt) return;
    ctx.writeConfig({ ...ctx.preferences, onboardingCompletedAt: new Date().toISOString() });
    ctx.broadcast();
  },
  refresh_analysis_cache: handleAnalysisCache,
  clear_analysis_cache: handleAnalysisCache,
  check_for_updates: (ctx: WorkbenchHostContext) => checkForUpdates(ctx),
  open_update_download: (ctx: WorkbenchHostContext, req: OpenUpdateDownloadReq) => {
    if (ctx.updateState.status !== 'available') throw new Error('当前没有可用的更新下载地址');
    const { downloadUrl, releasePageUrl } = ctx.updateState;
    const url = req.url ?? downloadUrl;
    if (url !== downloadUrl && url !== releasePageUrl) {
      throw new Error('地址与当前更新的发布链接不一致');
    }
    if (!ctx.options.openExternalUrl) throw new Error('未配置系统浏览器打开器');
    return ctx.options.openExternalUrl(SafeHttpsUrlSchema.parse(url));
  },
  open_external_url: (ctx: WorkbenchHostContext, req: OpenExternalUrlReq) => {
    if (!ctx.options.openExternalUrl) throw new Error('未配置系统浏览器打开器');
    return ctx.options.openExternalUrl(SafeExternalUrlSchema.parse(req.url));
  },
  choose_projects_directory: async (ctx: WorkbenchHostContext) => {
    if (!ctx.options.chooseProjectsDirectory) throw new Error('未配置作品库目录选择器');
    const chosen = await ctx.options.chooseProjectsDirectory();
    if (ctx.closed || !chosen) return;
    const directory = AbsolutePathSchema.parse(chosen.trim());
    if (isTemporaryLocation(directory)) {
      throw new Error('所选位置属于系统临时目录，可能被自动清理，请选择其他持久目录');
    }
    ctx.writeConfig({ ...ctx.preferences, projectsDirectory: directory });
    ctx.broadcast();
  },
  set_export_loudness: (ctx: WorkbenchHostContext, req: SetExportLoudnessReq) => {
    ctx.writeConfig({
      ...ctx.preferences,
      defaultExportPreset: {
        ...ctx.preferences.defaultExportPreset,
        normalizeLoudness: req.enabled,
      },
    });
    ctx.broadcast();
  },
  set_ffmpeg_path: (ctx: WorkbenchHostContext, req: SetFfmpegPathReq) => {
    const path = req.path?.trim();
    if (req.path !== null && (!path || path.includes('\u0000'))) {
      throw new Error('请输入有效的 FFmpeg 路径');
    }
    const next = { ...ctx.preferences };
    if (path) next.ffmpegPath = path;
    else delete next.ffmpegPath;
    ctx.writeConfig(next);
    if (ctx.current) {
      ctx.current.mediaSession.resetUnavailableProxies();
      ctx.current.mediaSession.reconcileVideoProxies(false, true);
    }
    ctx.broadcast();
  },
  set_ui_theme: (ctx: WorkbenchHostContext, req: SetUiThemeReq) => {
    ctx.writeConfig({ ...ctx.preferences, uiTheme: req.uiTheme });
    ctx.broadcast();
  },
  remove_recent_work: (ctx: WorkbenchHostContext, req: RemoveRecentWorkReq) => {
    ctx.writeConfig({
      ...ctx.preferences,
      recentWorks: ctx.preferences.recentWorks.filter((r) => r.path !== req.path),
    });
    ctx.broadcast();
  },
  set_project_cover: async (ctx: WorkbenchHostContext, req: SetProjectCoverReq) => {
    const directory = authorizeCoverDirectory(ctx, req.kind, req.directory);
    const filePath = req.filePath ?? (await ctx.options.chooseCoverImageFile?.());
    if (!filePath) return;
    ctx.covers.setCustomCoverFromFile(req.kind, directory, filePath);
    ctx.coverRevision++;
    ctx.broadcast();
  },
  clear_project_cover: (ctx: WorkbenchHostContext, req: ClearProjectCoverReq) => {
    const directory = authorizeCoverDirectory(ctx, req.kind, req.directory);
    ctx.covers.clearCustomCover(req.kind, directory);
    ctx.coverRevision++;
    ctx.broadcast();
  },
};
