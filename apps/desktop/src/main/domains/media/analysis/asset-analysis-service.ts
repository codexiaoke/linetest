import type {
  AssetAnalysisStatus,
  AssetRecord,
  AssetUnderstanding,
  AssetUnderstandingDetail,
} from '@linetest/contracts';
import { AssetAnalysisCache } from './asset-analysis-cache.js';
import { analysisRetry, readAssetUnderstandingDetail } from './asset-analysis-detail.js';
import { extractSourceFrames, renderAssetContactSheet } from './asset-analysis-images.js';
import { executeAnalysisJob, type AnalysisRunnerContext } from './asset-analysis-runner.js';
import { applyVisualNotes, type VisualNotesPatch } from './visual-notes.js';
import { analysisFfmpeg, withAnalysisSource } from './asset-analysis-source.js';
import {
  analysisEligibility,
  buildDoneAnalysisStatus,
  buildFailedAnalysisStatus,
  canStartCloudTranscription,
  initialAnalysisStatus,
  inspectionError,
  isSameAssetRegistration,
  isSameDuplicateGroup,
  needsAutoTranscript,
  publicAnalysisError,
  type AnalysisEntry,
  type AnalysisJob,
  type AssetAnalysisServiceOptions,
} from './asset-analysis-types.js';

export { analysisEligibility, initialAnalysisStatus };

/** 每个正式作品独占一个串行队列。素材取消/替换后旧代不能写缓存或发布快照。 */
export class AssetAnalysisService {
  private readonly entries = new Map<string, AnalysisEntry>();
  private readonly pending = new Map<AnalysisEntry, AnalysisJob>();
  private tail: Promise<void>;
  private readonly cache: AssetAnalysisCache;
  private draining: Promise<void> | undefined;
  private notification: ReturnType<typeof setTimeout> | undefined;
  private configVersion = 0;
  private readonly inspections = new Set<Promise<unknown>>();
  private assets: readonly AssetRecord[] | undefined;

  constructor(private readonly options: AssetAnalysisServiceOptions) {
    this.cache = new AssetAnalysisCache(options.directory);
    this.tail = this.cache.cleanStaging().catch(() => console.warn('未能清理分析暂存目录'));
    options.signal.addEventListener(
      'abort',
      () => {
        this.pending.clear();
        clearTimeout(this.notification);
      },
      { once: true },
    );
  }

  /** 作品关闭方先中止共享信号，再等待临时目录和在途进程释放。 */
  async settled() {
    await Promise.allSettled([this.tail, this.draining, ...this.inspections]);
  }

  private notify() {
    if (!this.notification && !this.options.signal.aborted) {
      this.notification = setTimeout(() => {
        this.notification = undefined;
        if (!this.options.signal.aborted) this.options.changed();
      }, 250);
    }
  }

  reconcile(assets: readonly AssetRecord[]) {
    if (this.assets === assets || this.options.signal.aborted) return;
    this.assets = assets;
    const next = new Map(assets.map((a) => [a.id, a]));
    for (const [id, entry] of this.entries) {
      const asset = next.get(id);
      if (asset && isSameAssetRegistration(asset, entry.asset)) continue;
      entry.lifetime.abort();
      this.pending.delete(entry);
      this.entries.delete(id);
    }
    for (const asset of assets) {
      if (this.entries.has(asset.id)) continue;
      const entry: AnalysisEntry = {
        asset,
        lifetime: new AbortController(),
        cacheGeneration: this.options.globalCache?.generation ?? 0,
        origins: {},
        status: initialAnalysisStatus(asset),
      };
      this.entries.set(asset.id, entry);
      if (entry.status.status === 'queued') this.pending.set(entry, 'load');
    }
    this.start();
  }

  states() {
    return Object.fromEntries(Array.from(this.entries, ([id, entry]) => [id, entry.status]));
  }

  status(id: string) {
    return this.entries.get(id)?.status;
  }

  understanding(id: string) {
    const entry = this.entries.get(id);
    return entry && entry.result?.sha256 === entry.asset.sha256 ? entry.result : undefined;
  }

  /** 与分析、补转写串行更新同一份清单。排队期间替换原件或关闭作品会取消此次保存。 */
  async saveVisualNotes(
    assetId: string,
    input: VisualNotesPatch,
    request?: AbortSignal,
  ): Promise<AssetUnderstanding | undefined> {
    const entry = this.entries.get(assetId);
    if (!entry?.result || entry.asset.kind === 'audio') return undefined;
    const signals = [entry.lifetime.signal, this.options.signal];
    const signal = AbortSignal.any(request ? [...signals, request] : signals);
    const patch = structuredClone(input);
    const { globalCache } = this.options;
    const generation = globalCache?.generation ?? 0;
    return this.serialize(async () => {
      signal.throwIfAborted();
      if (!entry.result || entry.status.status !== 'done') return undefined;
      const result = applyVisualNotes(entry.result, patch);
      await withAnalysisSource(this.options, entry.asset, signal, async () => {});
      await this.cache.update(result, signal);
      entry.result = result;
      this.syncDuplicateEntries(entry, result);
      this.notify();
      const { origins } = entry;
      const update = { local: this.cache, result, patch, signal, generation, origins };
      await globalCache?.save(update).catch(() => {
        signal.throwIfAborted();
        console.warn('无法保存跨作品视觉场记');
      });
      return result;
    });
  }

  /** 工具任务与素材、作品三者任一取消都须终止 FFmpeg；作品关闭方等待资源实际回收。 */
  private async inspect<T>(
    id: string,
    request: AbortSignal,
    fn: (entry: AnalysisEntry, ffmpeg: string, signal: AbortSignal) => Promise<T>,
  ) {
    const entry = this.entries.get(id);
    if (!entry || entry.asset.kind !== 'video') throw new Error('请指定已登记的视频素材');
    const signal = AbortSignal.any([request, entry.lifetime.signal, this.options.signal]);
    const task = (async () => {
      const ffmpeg = await analysisFfmpeg(this.options.ffmpegPath(), signal);
      return fn(entry, ffmpeg, signal);
    })();
    this.inspections.add(task);
    try {
      return await task;
    } catch (error) {
      throw inspectionError(error, signal);
    } finally {
      this.inspections.delete(task);
    }
  }

  /** 只投影当前登记代已验证的结果。单帧读取失败仅标记该帧，由用户决定是否重算。 */
  async readDetail(id: string, includeKeyframes: boolean): Promise<AssetUnderstandingDetail> {
    const entry = this.entries.get(id);
    if (!entry) throw new Error('素材未登记');
    if (entry.status.status !== 'done') throw new Error('素材分析尚未完成');
    const result = this.understanding(id);
    if (!result) throw new Error('素材理解缓存不可用');
    return readAssetUnderstandingDetail({
      entry,
      result,
      cache: this.cache,
      includeKeyframes,
      serviceSignal: this.options.signal,
    });
  }

  sourceFrames(id: string, times: readonly number[], request: AbortSignal) {
    return this.inspect(id, request, (entry, ffmpeg, signal) =>
      withAnalysisSource(this.options, entry.asset, signal, (path) =>
        extractSourceFrames(ffmpeg, path, times, {
          durationTicks: entry.result?.durationTicks,
          signal,
        }),
      ),
    );
  }

  async contactSheet(id: string, request: AbortSignal) {
    const entry = this.entries.get(id);
    const result = entry?.result;
    if (!entry || !result) throw new Error('素材分析尚未完成');
    try {
      return await this.inspect(id, request, (_entry, ffmpeg, signal) =>
        renderAssetContactSheet(ffmpeg, this.cache, result, signal),
      );
    } catch (error) {
      if (request.aborted || this.options.signal.aborted || entry.lifetime.signal.aborted)
        throw error;
      this.rebuild(entry);
      return { analysis: { ...entry.status, error: '关键帧拼图不可用，已重新排队分析' } };
    }
  }

  private enqueue(
    entry: AnalysisEntry,
    job: AnalysisJob,
    generation = this.options.globalCache?.generation ?? 0,
  ) {
    if (job === 'transcript') {
      if (this.pending.get(entry) === 'rebuild') return;
      entry.status = {
        ...entry.status,
        status: 'done',
        stage: 'transcript',
        progress: 1,
        transcriptStatus: 'transcribing',
      };
    } else {
      entry.status = { ...entry.status, status: 'queued', progress: 0 };
      delete entry.status.error;
    }
    entry.cacheGeneration = generation;
    this.pending.set(entry, job);
    this.notify();
    this.start();
  }

  private rebuild(entry: AnalysisEntry) {
    if (entry.status.status !== 'queued' && entry.status.status !== 'running')
      this.enqueue(entry, 'rebuild');
  }

  /** 共用原有重试检查。导演可以重建本地缓存，不能代替用户同意发送音频。 */
  retry(id: string): Promise<undefined>;
  retry(id: string, source: 'director', signal?: AbortSignal): Promise<string | undefined>;
  async retry(id: string, source: 'user' | 'director' = 'user', signal?: AbortSignal) {
    signal?.throwIfAborted();
    const entry = this.entries.get(id);
    if (!entry) throw new Error('素材未登记');
    const decision = await analysisRetry(this.cache, entry, {
      source,
      signal,
      recognition: this.options.recognition,
    });
    if (decision?.job && !entry.lifetime.signal.aborted) this.enqueue(entry, decision.job);
    return decision?.message;
  }

  /** 同意只绑定当前作品、素材登记代与识别配置代，读取原件后再次检查。 */
  transcribe(id: string) {
    const entry = this.entries.get(id);
    if (!canStartCloudTranscription(entry, this.options.recognition.summary())) {
      throw new Error('此素材当前无需云端转写或识别尚未配置');
    }
    entry.consent = this.configVersion;
    this.enqueue(entry, 'transcript');
  }

  configChanged() {
    this.configVersion++;
    const config = this.options.recognition.summary();
    for (const entry of this.entries.values()) {
      if (
        entry.status.status === 'done' &&
        entry.status.transcriptStatus !== 'transcribing' &&
        entry.result &&
        needsAutoTranscript(entry.result, config)
      ) {
        this.enqueue(entry, 'transcript');
      }
    }
  }

  private runnerContext(): AnalysisRunnerContext {
    return {
      options: this.options,
      cache: this.cache,
      getConfigVersion: () => this.configVersion,
      setStage: (entry, stage, progress, shotCount) =>
        this.stage(entry, stage, progress, shotCount),
    };
  }

  private async handleJobFailure(
    entry: AnalysisEntry,
    job: AnalysisJob,
    signal: AbortSignal,
    error: unknown,
  ): Promise<void> {
    if (signal.aborted) return;
    if (job === 'transcript' && entry.result) {
      const failed: AssetUnderstanding = {
        ...entry.result,
        transcript: { status: 'failed', error: publicAnalysisError(error, 'transcript') },
      };
      // 即使磁盘不可写，本次会话仍保留已验证的镜头及转写失败原因。
      await this.cache.update(failed, signal).catch(() => {});
      if (!signal.aborted) this.complete(entry, failed);
      return;
    }
    entry.status = buildFailedAnalysisStatus(entry, error);
  }

  private syncDuplicateEntries(entry: AnalysisEntry, result: AssetUnderstanding): void {
    // 重复登记共用转写与关键帧，但各登记仍单独核验过源文件并拥有独立的云端授权。
    for (const other of this.entries.values()) {
      if (!isSameDuplicateGroup(other, entry, result)) continue;
      if (this.pending.get(other) === 'transcript' && result.transcript.status !== 'done') continue;
      other.origins = { ...entry.origins };
      if (this.pending.get(other) === 'transcript') other.result = result;
      else this.complete(other, result);
    }
  }

  private async processPendingEntry(entry: AnalysisEntry, job: AnalysisJob): Promise<void> {
    const signal = AbortSignal.any([this.options.signal, entry.lifetime.signal]);
    if (signal.aborted) return;
    try {
      const global =
        analysisEligibility(entry.asset) === 'full' ? this.options.globalCache : undefined;
      const generation = entry.cacheGeneration;
      let result: AssetUnderstanding | undefined;
      const run = async () => {
        result = await executeAnalysisJob(this.runnerContext(), {
          entry,
          job,
          signal,
          generation,
          global,
        });
      };
      if (global) await global.exclusive(entry.asset.sha256, signal, run);
      else await run();
      if (!result) return;
      this.complete(entry, result);
      this.syncDuplicateEntries(entry, result);
      // 自动补转写属于同一次导入，不能在用户清空后以新一代任务重新填回旧缓存。
      if (needsAutoTranscript(result, this.options.recognition.summary()))
        this.enqueue(entry, 'transcript', generation);
    } catch (error) {
      await this.handleJobFailure(entry, job, signal, error);
    } finally {
      delete entry.consent;
      if (!signal.aborted) this.notify();
    }
  }

  private serialize<T>(run: () => Promise<T>) {
    const task = this.tail.then(run);
    this.tail = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  private start() {
    if (this.draining || !this.pending.size || this.options.signal.aborted) return;
    this.draining = this.serialize(async () => {
      for (const [entry, job] of this.pending) {
        this.pending.delete(entry);
        await this.processPendingEntry(entry, job);
      }
    }).finally(() => {
      this.draining = undefined;
      this.start();
    });
  }

  private stage(
    entry: AnalysisEntry,
    stage: NonNullable<AssetAnalysisStatus['stage']>,
    progress: number,
    shotCount = entry.status.shotCount,
  ) {
    entry.status = { ...entry.status, status: 'running', stage, progress, shotCount };
    this.notify();
  }

  private complete(entry: AnalysisEntry, result: AssetUnderstanding) {
    entry.result = result;
    entry.status = buildDoneAnalysisStatus(entry, result);
  }
}
