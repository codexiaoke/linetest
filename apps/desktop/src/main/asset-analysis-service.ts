import { dirname, join } from 'node:path';
import {
  type AssetAnalysisStatus,
  type AssetRecord,
  type AssetUnderstanding,
  type PronunciationRule,
} from '@linetest/contracts';
import { extractSourceFrames, renderAssetContactSheet } from './asset-analysis-images.js';
import { analyzeRegisteredMedia } from './asset-analysis-pipeline.js';
import { AssetAnalysisCache } from './asset-analysis-cache.js';
import {
  analysisFfmpeg,
  checkAnalysisContainer,
  verifyCachedSource,
  withAnalysisSource,
} from './asset-analysis-source.js';
import { MediaAnalysisError } from './media-analysis/index.js';
import { prepareRecognitionWav } from './speech-recognition-wav.js';
import type { SpeechRecognitionService } from './speech-recognition.js';

interface Entry {
  asset: AssetRecord;
  status: AssetAnalysisStatus;
  lifetime: AbortController;
  result?: AssetUnderstanding;
  consent?: number;
}
const initialStatus = (asset: AssetRecord): AssetAnalysisStatus => ({
  status: asset.kind === 'video' || asset.kind === 'audio' ? 'queued' : 'skipped',
  progress: 0,
  shotCount: 0,
  segmentCount: 0,
});
interface Options {
  directory: string;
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
      '抽帧时间超出素材时长',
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
  private readonly pending = new Set<Entry>();
  private readonly cache: AssetAnalysisCache;
  private draining: Promise<void> | undefined;
  private notification: ReturnType<typeof setTimeout> | undefined;
  private configVersion = 0;
  private readonly inspections = new Set<Promise<unknown>>();
  private assets: readonly AssetRecord[] | undefined;

  constructor(private readonly options: Options) {
    this.cache = new AssetAnalysisCache(options.directory);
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
    await Promise.allSettled([this.draining, ...this.inspections]);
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
      const entry: Entry = { asset, lifetime: new AbortController(), status: initialStatus(asset) };
      this.entries.set(asset.id, entry);
      if (entry.status.status === 'queued') this.pending.add(entry);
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
    return entry?.status.status === 'done' ? entry.result : undefined;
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

  sourceFrames(id: string, times: readonly number[], request: AbortSignal) {
    return this.inspect(id, request, (entry, ffmpeg, signal) =>
      withAnalysisSource(this.options.directory, entry.asset, signal, (path) =>
        extractSourceFrames(
          ffmpeg,
          path,
          times,
          entry.result?.durationTicks ?? entry.asset.durationTicks,
          signal,
        ),
      ),
    );
  }

  contactSheet(id: string, request: AbortSignal) {
    return this.inspect(id, request, async (entry, ffmpeg, signal) => {
      if (!entry.result) throw new Error('素材分析尚未完成');
      return renderAssetContactSheet(ffmpeg, this.cache, entry.result, signal);
    });
  }

  private enqueue(entry: Entry) {
    entry.status = { ...entry.status, status: 'queued', progress: 0 };
    delete entry.status.error;
    this.pending.add(entry);
    this.notify();
    this.start();
  }

  retry(id: string) {
    const entry = this.entries.get(id);
    if (!entry) throw new Error('素材未登记');
    if (
      entry.status.status === 'failed' ||
      entry.status.status === 'unsupported' ||
      (entry.status.status === 'done' && entry.result?.transcript.status === 'failed')
    )
      this.enqueue(entry);
  }

  /** 同意只绑定当前作品、素材登记代与识别配置代，读取原件后再次检查。 */
  transcribe(id: string) {
    const entry = this.entries.get(id);
    const config = this.options.recognition.summary();
    if (
      !entry ||
      entry.status.status !== 'done' ||
      !entry.result?.audio.hasAudio ||
      !['awaiting_consent', 'failed'].includes(entry.result.transcript.status) ||
      !config.configured ||
      config.driver !== 'openai_plugin'
    )
      throw new Error('此素材当前无需云端转写或识别尚未配置');
    entry.consent = this.configVersion;
    this.enqueue(entry);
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
      if (entry.status.status === 'done' && entry.result && this.needsTranscript(entry.result))
        this.enqueue(entry);
  }

  private start() {
    if (this.draining || !this.pending.size || this.options.signal.aborted) return;
    this.draining = Promise.resolve()
      .then(async () => {
        for (const entry of this.pending) {
          this.pending.delete(entry);
          const signal = AbortSignal.any([this.options.signal, entry.lifetime.signal]);
          if (signal.aborted) continue;
          try {
            await this.run(entry, signal);
          } catch (error) {
            if (!signal.aborted)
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
    entry.status = {
      status: 'done',
      progress: 1,
      stage: result.audio.hasAudio ? 'transcript' : 'audio',
      shotCount: result.shots.length,
      transcriptStatus: result.transcript.status,
      segmentCount:
        result.transcript.status === 'done' ? result.transcript.result.segments.length : 0,
    };
  }

  private async transcript(
    entry: Entry,
    path: string,
    signal: AbortSignal,
    cachedKind?: 'audio' | 'video',
  ): Promise<AssetUnderstanding['transcript']> {
    this.stage(entry, 'transcript', 0.8);
    const config = this.options.recognition.summary();
    const waiting = this.waitingForRecognition(entry, config);
    if (waiting) return { status: waiting };
    const version = this.configVersion;
    try {
      if (cachedKind) {
        const binary = await analysisFfmpeg(this.options.ffmpegPath(), signal);
        await checkAnalysisContainer(binary, path, cachedKind, signal);
        if (version !== this.configVersion) return { status: 'not_configured' };
      }
      let filePath = path;
      if (config.driver === 'openai_plugin') {
        // 云端只需要音轨，素材确认后也不上传视频画面。
        filePath = join(dirname(path), 'recognition.wav');
        await prepareRecognitionWav(
          { kind: 'file', filePath: path },
          filePath,
          signal,
          this.options.ffmpegPath(),
        );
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
    }
    // 配置在识别中切换，重新按新驱动的授权规则处理。
    return { status: 'not_configured' };
  }

  private async run(entry: Entry, signal: AbortSignal) {
    const { asset } = entry;
    if (asset.kind !== 'video' && asset.kind !== 'audio') return;
    const { directory, waitForProxies } = this.options;
    // 始终以内容缓存为准，同指纹的另一条登记可能刚完成转写。
    const cached = await this.cache.load(asset.sha256, asset.kind, signal);
    signal.throwIfAborted();
    let result: AssetUnderstanding;
    const refresh =
      cached &&
      (this.needsTranscript(cached) ||
        (entry.consent === this.configVersion && cached.transcript.status === 'awaiting_consent') ||
        (entry.result && cached.transcript.status === 'failed'));
    const waiting = refresh ? this.waitingForRecognition(entry) : undefined;
    if (cached && (!refresh || waiting)) {
      await verifyCachedSource(directory, asset, signal);
      result = waiting ? { ...cached, transcript: { status: waiting } } : cached;
      if (waiting) this.cache.update(result, signal);
    } else {
      await waitForProxies(signal);
      result = await withAnalysisSource(directory, asset, signal, async (path) => {
        if (cached) {
          const updated = {
            ...cached,
            transcript: await this.transcript(entry, path, signal, cached.kind),
          };
          this.cache.update(updated, signal);
          return updated;
        }
        return analyzeRegisteredMedia({
          kind: asset.kind === 'video' ? 'video' : 'audio',
          asset,
          path,
          signal,
          cache: this.cache,
          ffmpegPath: this.options.ffmpegPath(),
          waitForProxies,
          stage: (stage, progress, shotCount) => this.stage(entry, stage, progress, shotCount),
          transcribe: () => this.transcript(entry, path, signal),
        });
      });
    }
    signal.throwIfAborted();
    this.complete(entry, result);
    // 重复登记共用转写与关键帧，但各登记仍单独核验过源文件并拥有独立的云端授权。
    for (const other of this.entries.values())
      if (
        other !== entry &&
        other.status.status === 'done' &&
        other.result?.sha256 === result.sha256
      )
        this.complete(other, result);
    if (this.needsTranscript(result)) this.enqueue(entry);
  }
}
