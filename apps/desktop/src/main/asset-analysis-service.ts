import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  privateAudioSource,
  AssetUnderstandingDetailSchema,
  type AssetUnderstandingDetail,
  type AssetAnalysisStatus,
  type AssetRecord,
  type AssetUnderstanding,
  type PronunciationRule,
} from '@linetest/contracts';
import { extractSourceFrames, renderAssetContactSheet } from './asset-analysis-images.js';
import { analyzeRegisteredMedia } from './asset-analysis-pipeline.js';
import type { AnalysisOrigins, GlobalAnalysisCache } from './asset-analysis-global-cache.js';
import { AssetAnalysisCache } from './asset-analysis-cache.js';
import {
  analysisFfmpeg,
  checkAnalysisContainer,
  type AnalysisSourceHost,
  withAnalysisSource,
} from './asset-analysis-source.js';
import { MediaAnalysisError } from './media-analysis/index.js';
import { CompositionAssetError } from './media-analysis/composition-assets.js';
import { analyzeShotComposition, COMPOSITION_REVISION } from './media-analysis/shot-composition.js';
import { analyzeShotQuality, QUALITY_REVISION } from './media-analysis/shot-quality.js';
import { prepareRecognitionWav } from './speech-recognition-wav.js';
import type { SpeechRecognitionService } from './speech-recognition.js';

/** 登记来源优先于现有路径，已移出作品的口播也只能做本作品内统计。 */
export function analysisEligibility(asset: AssetRecord) {
  const source = privateAudioSource(asset);
  if (source === 'generated') return 'skip';
  if (source === 'recording') return asset.kind === 'audio' ? 'audio_only' : 'skip';
  return asset.kind === 'video' || asset.kind === 'audio' ? 'full' : 'skip';
}

type AnalysisJob = 'load' | 'rebuild' | 'transcript';
interface Entry {
  asset: AssetRecord;
  status: AssetAnalysisStatus;
  lifetime: AbortController;
  cacheGeneration: number;
  result?: AssetUnderstanding;
  origins: AnalysisOrigins;
  consent?: number;
  compositionError?: string;
}
/** 图片等无需后台分析的素材在分析队列建立前也可直接查询。 */
export const initialAnalysisStatus = (asset: AssetRecord): AssetAnalysisStatus => ({
  status: analysisEligibility(asset) === 'skip' ? 'skipped' : 'queued',
  progress: 0,
  shotCount: 0,
  segmentCount: 0,
});
interface Options extends AnalysisSourceHost {
  globalCache?: GlobalAnalysisCache;
  signal: AbortSignal;
  recognition: Pick<SpeechRecognitionService, 'summary' | 'transcribe'>;
  dictionary: () => readonly PronunciationRule[] | undefined;
  ffmpegPath: () => string | undefined;
  waitForProxies: (signal: AbortSignal) => Promise<void>;
  changed: () => void;
}
function publicError(error: unknown, stage: Entry['status']['stage']) {
  if (error instanceof MediaAnalysisError && error.code === 'UNSUPPORTED_CODEC')
    return (
      '该' +
      (stage === 'audio' ? '音频' : '视频') +
      '编码' +
      (error.codec && /^[\w+-]+$/.test(error.codec) ? '（' + error.codec + '）' : '') +
      '当前无法解码'
    );
  if (
    error instanceof Error &&
    [
      '登记的素材文件无法读取或身份已变化',
      '登记的素材内容指纹不符或文件已变化',
      '未找到可用的 LGPL FFmpeg',
    ].includes(error.message)
  )
    return error.message;
  return {
    shots: '无法读取或切分视频镜头',
    keyframes: '无法生成镜头关键帧',
    quality: '无法分析画面质量',
    composition: '无法分析画面构图',
    audio: '无法完成音频分析',
    transcript: '无法保存转写结果',
  }[stage ?? 'shots'];
}

/** 只返回允许公开的诊断，原始磁盘错误中可能含有作品外路径。 */
function inspectionError(error: unknown, signal: AbortSignal) {
  if (signal.aborted) return new Error('素材抽帧已取消');
  if (
    error instanceof Error &&
    [
      '抽帧时间超出素材画面时长',
      '无法确定素材时长',
      '登记的素材内容指纹不符或文件已变化',
      '登记的素材文件无法读取或身份已变化',
      '未找到可用的 LGPL FFmpeg',
    ].includes(error.message)
  )
    return error;
  return new Error('素材抽帧失败，请检查原件或重试分析');
}

/** 每个正式作品独占一个串行队列。素材取消/替换后旧代不能写缓存或发布快照。 */
export class AssetAnalysisService {
  private readonly entries = new Map<string, Entry>();
  private readonly pending = new Map<Entry, AnalysisJob>();
  private readonly ready: Promise<void>;
  private readonly cache: AssetAnalysisCache;
  private draining: Promise<void> | undefined;
  private notification: ReturnType<typeof setTimeout> | undefined;
  private configVersion = 0;
  private readonly inspections = new Set<Promise<unknown>>();
  private assets: readonly AssetRecord[] | undefined;

  constructor(private readonly options: Options) {
    this.cache = new AssetAnalysisCache(options.directory);
    this.ready = this.cache.cleanStaging().catch(() => console.warn('未能清理分析暂存目录'));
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
    await Promise.allSettled([this.ready, this.draining, ...this.inspections]);
  }

  private notify() {
    if (!this.notification && !this.options.signal.aborted)
      this.notification = setTimeout(() => {
        this.notification = undefined;
        if (!this.options.signal.aborted) this.options.changed();
      }, 250);
  }

  reconcile(assets: readonly AssetRecord[]) {
    if (this.assets === assets || this.options.signal.aborted) return;
    this.assets = assets;
    const next = new Map(assets.map((a) => [a.id, a]));
    for (const [id, entry] of this.entries) {
      const asset = next.get(id);
      if (
        asset &&
        asset.sha256 === entry.asset.sha256 &&
        asset.kind === entry.asset.kind &&
        asset.audioSource === entry.asset.audioSource &&
        asset.location.path === entry.asset.location.path &&
        asset.location.kind === entry.asset.location.kind
      )
        continue;
      entry.lifetime.abort();
      this.pending.delete(entry);
      this.entries.delete(id);
    }
    for (const asset of assets) {
      if (this.entries.has(asset.id)) continue;
      const entry: Entry = {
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

  /** 工具任务与素材、作品三者任一取消都须终止 FFmpeg；作品关闭方等待资源实际回收。 */
  private async inspect<T>(
    id: string,
    request: AbortSignal,
    fn: (entry: Entry, ffmpeg: string, signal: AbortSignal) => Promise<T>,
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
    const shots: AssetUnderstandingDetail['shots'] = [];
    for (const shot of result.shots) {
      const key = result.keyframes[shot.index];
      if (entry.lifetime.signal.aborted || this.options.signal.aborted)
        throw new Error('读取期间作品或素材登记已变更');
      if (includeKeyframes && key) {
        const jpeg = await this.cache.frame(result.sha256, key).catch(() => null);
        shots.push({ ...shot, jpeg });
      } else shots.push(shot);
    }
    if (entry.lifetime.signal.aborted || this.options.signal.aborted)
      throw new Error('读取期间作品或素材登记已变更');
    const transcript = result.transcript;
    return AssetUnderstandingDetailSchema.parse({
      shots,
      transcript:
        transcript.status === 'done'
          ? {
              status: 'done',
              segments: transcript.result.segments.map(({ startTick, endTick, text }) => ({
                startTick,
                endTick,
                text,
              })),
            }
          : transcript,
    });
  }

  sourceFrames(id: string, times: readonly number[], request: AbortSignal) {
    return this.inspect(id, request, (entry, ffmpeg, signal) =>
      withAnalysisSource(this.options, entry.asset, signal, (path) =>
        extractSourceFrames(ffmpeg, path, times, entry.result?.durationTicks, signal),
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
    entry: Entry,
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

  private rebuild(entry: Entry) {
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
    if (entry.status.status === 'failed' || entry.status.status === 'unsupported') {
      // 补画面分析时原件短暂离线也不能作废已付费的转写。
      this.enqueue(
        entry,
        entry.result && entry.status.stage !== 'quality' && entry.status.stage !== 'composition'
          ? 'rebuild'
          : 'load',
      );
      return;
    }
    const result = entry.result;
    if (entry.status.status !== 'done' || !result) return;
    try {
      for (const key of result.keyframes) {
        await this.cache.frame(result.sha256, key);
        signal?.throwIfAborted();
      }
    } catch {
      // 本轮取消只中止缓存核查，不能当作缺帧重建，也不打断作品共享分析。
      signal?.throwIfAborted();
      if (!entry.lifetime.signal.aborted && entry.result === result) this.rebuild(entry);
      return;
    }
    if (entry.result !== result || entry.lifetime.signal.aborted) return;
    if (result.kind === 'video' && (!result.qualityRevision || !result.compositionRevision)) {
      // 重新加载既有缓存，仅补缺失的画面分析；不得把这次重试解释成转写授权。
      if (entry.status.transcriptStatus !== 'transcribing') this.enqueue(entry, 'load');
      return;
    }
    if (entry.status.transcriptStatus === 'failed') {
      if (source === 'director' && this.options.recognition.summary().driver === 'openai_plugin')
        return '重新转写需要用户确认发送到云端';
      this.enqueue(entry, 'transcript');
    } else if (source === 'director' && entry.status.transcriptStatus !== 'transcribing') {
      return '分析正常，无需重试';
    }
  }

  /** 同意只绑定当前作品、素材登记代与识别配置代，读取原件后再次检查。 */
  transcribe(id: string) {
    const entry = this.entries.get(id);
    const config = this.options.recognition.summary();
    if (
      !entry ||
      entry.status.status !== 'done' ||
      entry.status.transcriptStatus === 'transcribing' ||
      !entry.result?.audio.hasAudio ||
      !['awaiting_consent', 'failed'].includes(entry.result.transcript.status) ||
      !config.configured ||
      config.driver !== 'openai_plugin'
    )
      throw new Error('此素材当前无需云端转写或识别尚未配置');
    entry.consent = this.configVersion;
    this.enqueue(entry, 'transcript');
  }

  private waitingForRecognition(entry: Entry, config = this.options.recognition.summary()) {
    if (!config.configured) return 'not_configured';
    if (config.driver === 'openai_plugin' && entry.consent !== this.configVersion)
      return 'awaiting_consent';
    return undefined;
  }

  private needsTranscript(result: AssetUnderstanding) {
    const config = this.options.recognition.summary();
    return (
      result.audio.hasAudio &&
      ((result.transcript.status === 'not_configured' && config.configured) ||
        (result.transcript.status === 'awaiting_consent' &&
          (!config.configured || config.driver === 'mcp')))
    );
  }

  configChanged() {
    this.configVersion++;
    for (const entry of this.entries.values())
      if (
        entry.status.status === 'done' &&
        entry.status.transcriptStatus !== 'transcribing' &&
        entry.result &&
        this.needsTranscript(entry.result)
      )
        this.enqueue(entry, 'transcript');
  }

  private start() {
    if (this.draining || !this.pending.size || this.options.signal.aborted) return;
    this.draining = this.ready
      .then(async () => {
        for (const [entry, job] of this.pending) {
          this.pending.delete(entry);
          const signal = AbortSignal.any([this.options.signal, entry.lifetime.signal]);
          if (signal.aborted) continue;
          try {
            const global =
              analysisEligibility(entry.asset) === 'full' ? this.options.globalCache : undefined;
            const generation = entry.cacheGeneration;
            const run = () => this.run(entry, job, signal, generation, global);
            if (global) await global.exclusive(entry.asset.sha256, signal, run);
            else await run();
          } catch (error) {
            if (signal.aborted) continue;
            if (job === 'transcript' && entry.result) {
              const failed: AssetUnderstanding = {
                ...entry.result,
                transcript: { status: 'failed', error: publicError(error, 'transcript') },
              };
              // 即使磁盘不可写，本次会话仍保留已验证的镜头及转写失败原因。
              await this.cache.update(failed, signal).catch(() => {});
              if (!signal.aborted) this.complete(entry, failed);
            } else
              entry.status = {
                ...entry.status,
                status:
                  error instanceof MediaAnalysisError && error.code === 'UNSUPPORTED_CODEC'
                    ? 'unsupported'
                    : 'failed',
                error: publicError(error, entry.status.stage),
              };
          } finally {
            delete entry.consent;
            if (!signal.aborted) this.notify();
          }
        }
      })
      .finally(() => {
        this.draining = undefined;
        this.start();
      });
  }

  private stage(
    entry: Entry,
    stage: NonNullable<AssetAnalysisStatus['stage']>,
    progress: number,
    shotCount = entry.status.shotCount,
  ) {
    entry.status = { ...entry.status, status: 'running', stage, progress, shotCount };
    this.notify();
  }

  private complete(entry: Entry, result: AssetUnderstanding) {
    entry.result = result;
    const warnings = [];
    if (result.kind === 'video') {
      if (!result.qualityRevision) warnings.push('无法分析画面质量');
      if (!result.compositionRevision) warnings.push(entry.compositionError ?? '无法分析画面构图');
    }
    entry.status = {
      status: 'done',
      progress: 1,
      ...(warnings.length > 0 && { error: warnings.join('，') }),
      stage:
        result.audio.hasAudio && result.transcript.status !== 'not_applicable'
          ? 'transcript'
          : 'audio',
      shotCount: result.shots.length,
      transcriptStatus: result.transcript.status,
      segmentCount:
        result.transcript.status === 'done' ? result.transcript.result.segments.length : 0,
    };
  }

  /** 两个阶段分别核验原件并原子发布。任一失败不回滚已完成的阶段，也不阻塞另一阶段。 */
  private async addVisualAnalysis(
    entry: Entry,
    base: AssetUnderstanding,
    signal: AbortSignal,
    verifiedBinary?: string,
  ) {
    let result = base;
    for (const stage of ['quality', 'composition'] as const) {
      if (stage === 'quality' ? result.qualityRevision : result.compositionRevision) continue;
      this.stage(entry, stage, stage === 'quality' ? 0.9 : 0.93, result.shots.length);
      await this.options.waitForProxies(signal);
      if (stage === 'composition') delete entry.compositionError;
      const next = await withAnalysisSource(this.options, entry.asset, signal, async (path) => {
        try {
          const binary =
            verifiedBinary ?? (await analysisFfmpeg(this.options.ffmpegPath(), signal));
          await checkAnalysisContainer(binary, path, 'video', signal);
          if (stage === 'quality') {
            const qualities = await analyzeShotQuality(binary, path, result.shots, signal);
            return {
              ...result,
              qualityRevision: QUALITY_REVISION,
              shots: result.shots.map((shot, i) => ({ ...shot, quality: qualities[i] })),
            };
          }
          const compositions = await analyzeShotComposition(
            binary,
            path,
            result.shots,
            signal,
            (done) => {
              this.stage(entry, stage, 0.93 + (0.06 * done) / result.shots.length);
            },
          );
          if (compositions.length !== result.shots.length) throw new Error('构图检测不完整');
          return {
            ...result,
            compositionRevision: COMPOSITION_REVISION,
            shots: result.shots.map((shot, i) => ({ ...shot, composition: compositions[i] })),
          };
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof CompositionAssetError) entry.compositionError = error.message;
          return;
        }
      });
      if (!next) continue;
      try {
        await this.cache.update(next, signal);
        result = next;
      } catch {
        signal.throwIfAborted();
      }
    }
    return result;
  }

  private async transcript(
    entry: Entry,
    path: string,
    signal: AbortSignal,
    verifyUnchanged: () => Promise<void>,
    cachedKind?: 'audio' | 'video',
  ): Promise<AssetUnderstanding['transcript']> {
    if (analysisEligibility(entry.asset) === 'audio_only') return { status: 'not_applicable' };
    if (!cachedKind) this.stage(entry, 'transcript', 0.8);
    const config = this.options.recognition.summary();
    const waiting = this.waitingForRecognition(entry, config);
    if (waiting) return { status: waiting };
    const version = this.configVersion;
    let wavDir: string | undefined;
    try {
      if (cachedKind) {
        const binary = await analysisFfmpeg(this.options.ffmpegPath(), signal);
        await checkAnalysisContainer(binary, path, cachedKind, signal);
        if (version !== this.configVersion) return { status: 'not_configured' };
      }
      let filePath = path;
      if (config.driver === 'openai_plugin') {
        // 云端只接收独占暂存的 WAV。转码后再核对原件及授权代，崩溃残留由作品下次打开清理。
        wavDir = await this.cache.stage();
        filePath = join(wavDir, 'recognition.wav');
        await prepareRecognitionWav(
          { kind: 'file', filePath: path },
          filePath,
          signal,
          this.options.ffmpegPath(),
        );
        await verifyUnchanged();
        if (version !== this.configVersion) return { status: 'not_configured' };
      }
      signal.throwIfAborted();
      const result = await this.options.recognition.transcribe(
        { kind: 'file', filePath },
        { pronunciationDict: this.options.dictionary() },
        signal,
      );
      signal.throwIfAborted();
      if (version === this.configVersion) return { status: 'done', result };
    } catch {
      signal.throwIfAborted();
      if (version === this.configVersion)
        return { status: 'failed', error: '语音识别失败，请检查识别配置后重试' };
    } finally {
      if (wavDir) await rm(wavDir, { recursive: true, force: true });
    }
    // 配置在识别中切换，重新按新驱动的授权规则处理。
    return { status: 'not_configured' };
  }

  /** 全局副本只在原件通过本作品的身份核验后落地。共享缓存读写失败不得中断作品内分析。 */
  private async restore(
    entry: Entry,
    job: AnalysisJob,
    signal: AbortSignal,
    global?: GlobalAnalysisCache,
  ) {
    const { asset } = entry;
    const local =
      job === 'transcript' && entry.result
        ? entry.result
        : await this.cache.load(asset.sha256, asset.kind, signal, job === 'rebuild');
    // 从作品磁盘重读后所有字段重新视为未知。仅当前队列里的同一份内存结果可保留来源。
    if (!local || local !== entry.result) entry.origins = {};
    const complete =
      local &&
      (local.kind === 'audio' || (local.qualityRevision && local.compositionRevision)) &&
      (!local.audio.hasAudio || local.transcript.status === 'done');
    if (!global || complete) return local;
    return withAnalysisSource(this.options, asset, signal, async () => {
      try {
        const restored = await global.restore(this.cache, asset.sha256, asset.kind, local, signal);
        if (restored && restored !== local) {
          if (!local) entry.origins.base = 'global';
          if (!local?.qualityRevision && restored.qualityRevision) entry.origins.quality = 'global';
          if (!local?.compositionRevision && restored.compositionRevision)
            entry.origins.composition = 'global';
          if (restored.transcript.status === 'done' && restored.transcript !== local?.transcript)
            entry.origins.transcript = 'global';
        }
        return restored;
      } catch {
        signal.throwIfAborted();
        console.warn('无法读取跨作品分析缓存');
        return local;
      }
    });
  }

  private async run(
    entry: Entry,
    job: AnalysisJob,
    signal: AbortSignal,
    generation: number,
    global?: GlobalAnalysisCache,
  ) {
    const { asset } = entry;
    if (asset.kind !== 'video' && asset.kind !== 'audio') return;
    const { waitForProxies } = this.options;
    await waitForProxies(signal);
    signal.throwIfAborted();
    let result: AssetUnderstanding;
    const cached = await this.restore(entry, job, signal, global);
    if (job === 'transcript' && cached) {
      const base = cached;
      result = await withAnalysisSource(this.options, asset, signal, async (path, verify) => {
        // 同指纹的另一登记可能已完成识别；本登记仍独立核验原件。
        if (base.transcript.status === 'done') return base;
        return {
          ...base,
          transcript: await this.transcript(entry, path, signal, verify, base.kind),
        };
      });
      if (result !== base) await this.cache.update(result, signal);
    } else {
      if (cached?.kind === 'video' && (!cached.qualityRevision || !cached.compositionRevision)) {
        result = await this.addVisualAnalysis(entry, cached, signal);
      } else if (cached) {
        result = await withAnalysisSource(this.options, asset, signal, async () => cached);
        // 转写适用性属于登记来源；同指纹的导入录音仍可复用统计并独立补转写。
        if (result.audio.hasAudio && analysisEligibility(asset) === 'audio_only')
          result = { ...result, transcript: { status: 'not_applicable' } };
        else if (result.transcript.status === 'not_applicable')
          result = { ...result, transcript: { status: 'not_configured' } };
      } else {
        const { fresh, binary } = await analyzeRegisteredMedia({
          kind: asset.kind,
          asset,
          host: this.options,
          signal,
          cache: this.cache,
          ffmpegPath: this.options.ffmpegPath(),
          waitForProxies,
          stage: (stage, progress, shotCount) => this.stage(entry, stage, progress, shotCount),
          transcribe: (path, verify) => this.transcript(entry, path, signal, verify),
        });
        result =
          fresh.kind === 'video'
            ? await this.addVisualAnalysis(entry, fresh, signal, binary)
            : fresh;
      }
    }
    // 与还原后的基线比较，只标记实际完成的阶段。重开旧作品或单纯命中缓存不会触发发布。
    const computed: AnalysisOrigins = {};
    if (!cached) computed.base = 'computed';
    if (!cached?.qualityRevision && result.qualityRevision) computed.quality = 'computed';
    if (!cached?.compositionRevision && result.compositionRevision)
      computed.composition = 'computed';
    if (result.transcript.status === 'done' && result.transcript !== cached?.transcript)
      computed.transcript = 'computed';
    Object.assign(entry.origins, computed);
    if (global && Object.keys(computed).length)
      await global.save(this.cache, result, entry.origins, generation, signal).catch(() => {
        if (!signal.aborted) console.warn('无法保存跨作品分析缓存');
      });
    signal.throwIfAborted();
    this.complete(entry, result);
    // 重复登记共用转写与关键帧，但各登记仍单独核验过源文件并拥有独立的云端授权。
    for (const other of this.entries.values())
      if (
        other !== entry &&
        other.status.status === 'done' &&
        other.result?.sha256 === result.sha256 &&
        other.asset.kind === asset.kind &&
        analysisEligibility(other.asset) === analysisEligibility(asset)
      ) {
        if (this.pending.get(other) === 'transcript' && result.transcript.status !== 'done')
          continue;
        other.origins = { ...entry.origins };
        if (this.pending.get(other) === 'transcript') other.result = result;
        else this.complete(other, result);
      }
    // 自动补转写属于同一次导入，不能在用户清空后以新一代任务重新填回旧缓存。
    if (this.needsTranscript(result)) this.enqueue(entry, 'transcript', generation);
  }
}
