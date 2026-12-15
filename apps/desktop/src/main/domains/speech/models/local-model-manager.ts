import { randomUUID } from 'node:crypto';
import { rename, rm } from 'node:fs/promises';
import {
  LocalModelsSnapshotSchema,
  RecommendedLocalModelSchema,
  SafeRelativeDirSchema,
  type InstalledLocalModel,
  type LocalModelCapability,
  type LocalModelDownloadTask,
  type RecommendedLocalModel,
} from '@linetest/contracts';
import { canonicalPath } from '../../../infra/acp-policy.js';
import { probeSpeechRuntime } from '../local-runtime/index.js';
import { downloadPath, installDownload } from './model-download.js';
import {
  downloaded,
  libraryPath,
  listDownloads,
  migrateLibrary,
  readImports,
  registerModels,
  resolveModel,
  validateExistingLibrary,
  writeImports,
} from './model-store.js';
import { RECOMMENDED_LOCAL_MODELS } from './recommended-catalog.js';

/** 模型库根目录来自宿主配置；测试可注入合成清单和下载响应。 */
export interface LocalModelManagerOptions {
  modelsDirectory: string;
  catalog?: readonly RecommendedLocalModel[];
  runtimeDir?: string;
  shutdown?: AbortSignal;
  fetch?: typeof fetch;
}
type OnUpdate = (task: LocalModelDownloadTask) => void;
interface ActiveDownload {
  controller: AbortController;
  result: Promise<InstalledLocalModel | undefined>;
  cancel: boolean;
}

/** 主进程唯一写入方。不同模型可以同时下载，迁移期间禁止启动任何写任务。 */
export class LocalModelManager {
  private root: string;
  private readonly catalog: RecommendedLocalModel[];
  private readonly tasks = new Map<string, LocalModelDownloadTask>();
  private readonly active = new Map<string, ActiveDownload>();
  private readonly deleting = new Set<string>();
  private writers = 0;
  private migrating = false;
  private runtime: ReturnType<typeof probeSpeechRuntime> | undefined;

  constructor(private readonly options: LocalModelManagerOptions) {
    this.root = canonicalPath(options.modelsDirectory);
    this.catalog = (options.catalog ?? RECOMMENDED_LOCAL_MODELS).map((item) => {
      SafeRelativeDirSchema.parse(item.id);
      return RecommendedLocalModelSchema.parse(item);
    });
  }

  get modelsDirectory() {
    return this.root;
  }

  /** 工作台只获取公开摘要，不展开私有登记表与原生路径。 */
  listInstalled(): InstalledLocalModel[] {
    return [...listDownloads(this.root), ...readImports(this.root).map((item) => item.model)];
  }

  /** 快照读取失败不能阻断工作台启动。体检和写入仍走严格读取，损坏的登记表绝不覆盖。 */
  librarySnapshot() {
    let installed: InstalledLocalModel[];
    try {
      installed = this.listInstalled();
    } catch {
      installed = [];
    }
    return { modelsDirectory: this.root, installed, downloads: [...this.tasks.values()] };
  }

  /** 多次进度更新复用同一进程版本探测结果；首次超时或失败时不永久缓存，允许后续刷新恢复。 */
  async snapshot() {
    const runtime = await (this.runtime ??= probeSpeechRuntime(
      this.options.runtimeDir,
      this.options.shutdown,
    ));
    if (!runtime.available) this.runtime = undefined;
    return LocalModelsSnapshotSchema.parse({
      ...this.librarySnapshot(),
      runtimeAvailable: runtime.available,
      ...(runtime.available && { runtimeVersion: runtime.version }),
    });
  }

  /** 真实路径只能交给主进程里的识别与配音适配器。 */
  resolveInstalledModel(modelId: string) {
    return resolveModel(this.root, modelId);
  }

  private checkWritable(id?: string) {
    if (this.migrating || (id && (this.deleting.has(id) || this.active.has(id))))
      throw new Error('模型正在处理，请稍后重试');
  }

  /** 暂停、失败后重新调用会复用原有断点。取消和暂停正常返回空值，其他失败抛出安全提示。 */
  async downloadModel(modelId: string, options: { onUpdate?: OnUpdate } = {}) {
    this.checkWritable(modelId);
    const model = this.catalog.find((entry) => entry.id === modelId);
    if (!model || !['Apache-2.0', 'MIT'].includes(model.licenseSpdx))
      throw new Error('未找到可下载的推荐模型');
    const installed = downloaded(this.root, modelId);
    if (installed) {
      this.resolveInstalledModel(modelId);
      return installed;
    }
    const active: ActiveDownload = {
      controller: new AbortController(),
      cancel: false,
      result: Promise.resolve(undefined),
    };
    this.active.set(modelId, active);
    active.result = Promise.resolve()
      .then(() => this.runDownload(model, active, options.onUpdate))
      .finally(() => this.active.delete(modelId));
    return active.result;
  }

  private async runDownload(
    model: RecommendedLocalModel,
    active: ActiveDownload,
    onUpdate?: OnUpdate,
  ) {
    const modelId = model.id;
    let task: LocalModelDownloadTask = {
      modelId,
      status: 'queued',
      receivedBytes: 0,
      totalBytes: model.estimatedBytes,
      mirrorIndex: 0,
    };
    const update = (patch: Partial<LocalModelDownloadTask>) => {
      task = { ...task, ...patch };
      this.tasks.set(modelId, task);
      try {
        onUpdate?.({ ...task });
      } catch {
        // 视图刷新失败不改变磁盘提交结果。
      }
    };
    update({});
    const signal = active.controller.signal;
    try {
      return await installDownload({
        root: this.root,
        model,
        fetch: this.options.fetch ?? globalThis.fetch,
        signal,
        update,
      });
    } catch {
      if (!signal.aborted) {
        const error = '模型下载或校验失败，请检查网络、磁盘空间和模型文件';
        update({ status: 'failed', error, speedBytesPerSec: 0 });
        throw new Error(error);
      }
      if (active.cancel)
        await rm(downloadPath(this.root, modelId), { recursive: true, force: true });
      update({
        status: active.cancel ? 'cancelled' : 'paused',
        speedBytesPerSec: 0,
        ...(active.cancel && { receivedBytes: 0 }),
      });
      return undefined;
    }
  }

  /** 退出时等待全部文件句柄关闭。保留断点，下次同一模型仍可续传。 */
  async pauseAllDownloads() {
    await Promise.allSettled([...this.active.keys()].map((id) => this.pauseDownload(id)));
  }

  /** 中止读取并等待下载器关闭文件，保留 .part。 */
  async pauseDownload(modelId: string) {
    const active = this.active.get(modelId);
    active?.controller.abort();
    await active?.result;
  }

  /** 删除断点前等待文件关闭。应用重启后也能清理上次留下的断点。 */
  async cancelDownload(modelId: string) {
    if (!this.catalog.some((entry) => entry.id === modelId)) throw new Error('未知模型');
    if (this.tasks.get(modelId)?.status === 'completed') return;
    const active = this.active.get(modelId);
    if (active) {
      active.cancel = true;
      active.controller.abort();
      await active.result;
      return;
    }
    this.checkWritable(modelId);
    this.deleting.add(modelId);
    try {
      await rm(downloadPath(this.root, modelId), { recursive: true, force: true });
      this.tasks.set(modelId, { modelId, status: 'cancelled', receivedBytes: 0, mirrorIndex: 0 });
    } finally {
      this.deleting.delete(modelId);
    }
  }

  /** 外部目录不移动、不复制。一次选择含两个 MLX 变体的父目录时同时登记，返回首项。 */
  async importLocalDirectory(directory: string, capabilityHint?: LocalModelCapability) {
    this.checkWritable();
    this.writers++;
    try {
      return await registerModels(this.root, directory, capabilityHint);
    } finally {
      this.writers--;
    }
  }

  /** 只有清单、目录名与请求 ID 三者一致的下载目录才允许递归删除。 */
  async deleteModel(modelId: string) {
    this.checkWritable(modelId);
    const imports = readImports(this.root);
    const remaining = imports.filter((item) => item.model.id !== modelId);
    if (remaining.length !== imports.length) return writeImports(this.root, remaining);
    if (!downloaded(this.root, modelId)) throw new Error('未找到已安装模型');
    this.deleting.add(modelId);
    const target = libraryPath(this.root, modelId);
    const trash = libraryPath(this.root, `.trash-${modelId}-${randomUUID().slice(0, 8)}`);
    try {
      // 先同目录原子改名再清理，防止 Windows 文件占用导致删到一半破坏清单。
      await rename(target, trash);
      await rm(trash, { recursive: true, force: true });
      this.tasks.delete(modelId);
    } finally {
      this.deleting.delete(modelId);
    }
  }

  /** 配置落盘和切换根目录在同一写锁下完成。保存失败时仍沿用原库和原任务。 */
  async migrateModelsDirectory(
    nextDirectory: string,
    options: { migrateExisting?: boolean; save?: (directory: string) => void } = {},
  ) {
    this.checkWritable();
    if (this.active.size || this.writers || this.deleting.size)
      throw new Error('请等待模型任务结束');
    this.migrating = true;
    try {
      const target = canonicalPath(nextDirectory);
      if (target === this.root) return this.root;
      if (options.migrateExisting === false) {
        // 切到已有模型库前先验证目录不重叠且清单完好，不允许覆盖损坏的导入登记。
        validateExistingLibrary(this.root, target);
      } else {
        await migrateLibrary(this.root, target);
      }
      options.save?.(target);
      this.root = target;
      this.tasks.clear();
      return this.root;
    } finally {
      this.migrating = false;
    }
  }
}
