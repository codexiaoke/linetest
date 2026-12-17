import { AbsolutePathSchema, type LocalModelDownloadTask } from '@linetest/contracts';
import { resolveReusableSpeechKey, withSavedSpeechProfile } from '../../domains/speech/index.js';
import { isTemporaryLocation } from '../../infra/config/projects-directory.js';
import type { HostRequest, WorkbenchHostContext } from '../types.js';
import { refreshSpeechPlans, saveSpeechRecognitionConfig } from '../voice-align.js';

type Request<T extends HostRequest['type']> = Extract<HostRequest, { type: T }>;

/** 状态和第一批字节立即可见，连续分片合并广播。下载不占生命周期队列，允许中途暂停。 */
async function download(ctx: WorkbenchHostContext, { modelId }: Request<'download_local_model'>) {
  let previous: LocalModelDownloadTask | undefined;
  let last = 0;
  let timer: NodeJS.Timeout | undefined;
  const publish = () => {
    clearTimeout(timer);
    timer = undefined;
    last = performance.now();
    if (!ctx.closed) ctx.broadcast();
  };
  const onUpdate = (task: LocalModelDownloadTask) => {
    if (ctx.closed) return;
    // 仅任务在分片到达时改变，沿用已探测的安装清单。结束后再由管理器统一刷新磁盘状态。
    const { downloads } = ctx.localModelsSnapshot;
    const index = downloads.findIndex((item) => item.modelId === task.modelId);
    ctx.localModelsSnapshot = {
      ...ctx.localModelsSnapshot,
      downloads: index < 0 ? [...downloads, task] : downloads.with(index, task),
    };
    const wait = 120 - (performance.now() - last);
    if (previous?.status !== task.status || !previous.receivedBytes || wait <= 0) publish();
    else timer ??= setTimeout(publish, wait);
    previous = task;
  };
  try {
    await ctx.localModels.downloadModel(modelId, { onUpdate });
  } finally {
    clearTimeout(timer);
    if (!ctx.closed) await ctx.refreshLocalModels();
  }
}

/** 切换或移除模型时，一并撤销旧模型的连接测试结果与正在进行的转写。 */
async function releaseModels(ctx: WorkbenchHostContext, id?: string) {
  const config = ctx.preferences.speechRecognition;
  if (config.driver === 'local_model' && (!id || config.modelId === id)) {
    ctx.speechRecognition.onConfigChanged();
  }
  if (ctx.speechWorker.runningSession) {
    await ctx.speechWorker.unload('all').catch(() => ctx.speechWorker.dispose());
  }
}

async function chooseDirectory(
  ctx: WorkbenchHostContext,
  { migrateExisting }: Request<'choose_models_directory'>,
) {
  const chosen = await ctx.options.chooseModelsDirectory?.();
  if (!chosen || ctx.closed) return;
  const directory = AbsolutePathSchema.parse(chosen);
  if (isTemporaryLocation(directory)) throw new Error('模型库不能使用系统临时目录，请选择其他位置');
  await ctx.localModels.migrateModelsDirectory(directory, {
    migrateExisting,
    save(modelsDirectory) {
      ctx.shutdown.signal.throwIfAborted();
      ctx.writeConfig({ ...ctx.preferences, modelsDirectory });
    },
  });
  await releaseModels(ctx);
  await ctx.refreshLocalModels();
}

/** 只接受显式授权的账号和用途。识别沿用设置页保存入口，确保换端点时撤销录音授权。 */
function reuseKey(ctx: WorkbenchHostContext, req: Request<'reuse_provider_key_for_speech'>) {
  const input = {
    accounts: ctx.preferences.builtinProviders,
    providerAccountId: req.providerAccountId,
    existingProfiles: ctx.preferences.speechProfiles,
    profileId: req.profileId,
  };
  if (req.target === 'asr') {
    const patch = resolveReusableSpeechKey({ ...input, target: req.target });
    saveSpeechRecognitionConfig(ctx, { driver: 'openai_plugin' }, patch);
    return;
  }
  const profile = resolveReusableSpeechKey({ ...input, target: req.target });
  const { config } = withSavedSpeechProfile(ctx.preferences, profile, true);
  if (!config.activeSpeechProfileId && profile.enabled) config.activeSpeechProfileId = profile.id;
  ctx.writeConfig(config);
  ctx.speech.disposeMcpClient();
  refreshSpeechPlans(ctx);
}

export const localModelsHandlers = {
  download_local_model: download,
  pause_local_model_download: async (
    ctx: WorkbenchHostContext,
    req: Request<'pause_local_model_download'>,
  ) => {
    await ctx.localModels.pauseDownload(req.modelId);
    await ctx.refreshLocalModels();
  },
  cancel_local_model_download: async (
    ctx: WorkbenchHostContext,
    req: Request<'cancel_local_model_download'>,
  ) => {
    await ctx.localModels.cancelDownload(req.modelId);
    await ctx.refreshLocalModels();
  },
  import_local_model_directory: async (
    ctx: WorkbenchHostContext,
    req: Request<'import_local_model_directory'>,
  ) => {
    const directory = await ctx.options.chooseLocalModelDirectory?.();
    if (ctx.closed || !directory) return;
    await ctx.localModels.importLocalDirectory(AbsolutePathSchema.parse(directory), req.capability);
    await ctx.refreshLocalModels();
  },
  delete_local_model: async (ctx: WorkbenchHostContext, req: Request<'delete_local_model'>) => {
    await releaseModels(ctx, req.modelId);
    await ctx.localModels.deleteModel(req.modelId);
    await ctx.refreshLocalModels();
  },
  choose_models_directory: chooseDirectory,
  reuse_provider_key_for_speech: reuseKey,
};
