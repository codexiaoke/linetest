import { lstat, mkdir, readdir, rm, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import type { AssetUnderstanding } from '@linetest/contracts';
import { workPath } from '../../../infra/acp-policy.js';
import { AssetAnalysisCache } from './asset-analysis-cache.js';
import { applyVisualNotes, type VisualNotesPatch } from './visual-notes.js';
import { awaitWithAbort } from '../../../infra/abort.js';

type Usage = { bytes: number; lastUsed: number };

/** 仅由当前进程记录可信字段。基础项含切镜、关键帧、时长和音频统计，绝不采信作品自报的来源。 */
export type AnalysisOrigins = Partial<
  Record<'base' | 'quality' | 'composition' | 'transcript', 'computed' | 'global'>
>;

function hasMatchingShotBoundaries(base: AssetUnderstanding, other: AssetUnderstanding): boolean {
  if (base.shots.length !== other.shots.length) return false;
  return base.shots.every(
    (s, i) => s.startTick === other.shots[i]?.startTick && s.endTick === other.shots[i]?.endTick,
  );
}

function canSupplementField(
  origins: AnalysisOrigins | undefined,
  field: keyof AnalysisOrigins,
): boolean {
  return !origins || Boolean(origins[field]);
}

function hasTrustedOrigins(next: AssetUnderstanding, origins: AnalysisOrigins): boolean {
  if (!origins.base) return false;
  if (next.transcript.status === 'done' && !origins.transcript) return false;
  if (next.qualityRevision && !origins.quality) return false;
  if (next.compositionRevision && !origins.composition) return false;
  return true;
}

/** 两份结果只互补缺项。镜头边界不同不能按序号移植质量或构图，转写则只依赖原片。 */
function supplement(
  base: AssetUnderstanding,
  other: AssetUnderstanding,
  origins?: AnalysisOrigins,
) {
  const result = { ...base };
  const canSupplementTranscript =
    canSupplementField(origins, 'transcript') &&
    base.audio.hasAudio &&
    base.transcript.status !== 'done' &&
    other.transcript.status === 'done';
  if (canSupplementTranscript) {
    result.transcript = other.transcript;
    result.cleanSegments = other.cleanSegments;
  }
  // 仅从全局向作品补场记，反向只接收调用方这次明确提供的补丁。
  if (!origins && !base.visualNote && other.visualNote) result.visualNote = other.visualNote;
  if (!hasMatchingShotBoundaries(base, other)) return result;

  return supplementVisuals(result, other, origins);
}

function supplementVisuals(
  result: AssetUnderstanding,
  other: AssetUnderstanding,
  origins?: AnalysisOrigins,
) {
  const quality =
    canSupplementField(origins, 'quality') && !result.qualityRevision
      ? other.qualityRevision
      : undefined;
  const composition =
    canSupplementField(origins, 'composition') && !result.compositionRevision
      ? other.compositionRevision
      : undefined;
  if (quality) result.qualityRevision = quality;
  if (composition) {
    result.compositionRevision = composition;
    if (other.composition) result.composition = other.composition;
  }
  const notes =
    !origins && other.shots.some((s, i) => s.visualNote && !result.shots[i]?.visualNote);
  if (quality || composition || notes) {
    result.shots = result.shots.map((shot, i) => ({
      ...shot,
      ...(quality && {
        quality: other.shots[i]?.quality,
        usableRanges: other.shots[i]?.usableRanges,
      }),
      ...(notes && !shot.visualNote && { visualNote: other.shots[i]?.visualNote }),
      ...(composition && { composition: other.shots[i]?.composition }),
    }));
  }
  return result;
}

/** 路径可能藏在识别服务回传的模型名里。只共享时间戳与台词，失败或等待状态由各作品自行决定。 */
function shareable(result: AssetUnderstanding): AssetUnderstanding {
  if (!result.audio.hasAudio) return result;
  if (result.transcript.status !== 'done')
    return { ...result, transcript: { status: 'not_configured' } };
  const { protocol, durationTicks, segments } = result.transcript.result;
  return {
    ...result,
    transcript: { status: 'done', result: { protocol, durationTicks, segments } },
  };
}

/** 只统计普通文件，既不追随符号链接也不读取原片。 */
async function measure(path: string): Promise<Usage> {
  const stat = await lstat(path);
  let bytes = 0;
  if (stat.isDirectory()) {
    for (const file of await readdir(path, { withFileTypes: true, recursive: true })) {
      if (file.isFile()) bytes += (await lstat(join(file.parentPath, file.name))).size;
    }
  }
  return { bytes, lastUsed: stat.mtimeMs };
}

/**
 * 单实例桌面主进程按配置目录持有一份。相同指纹串行核验和补算，不同素材仅在操作共享文件时互斥。
 * 占用表首次使用从磁盘重建，之后仅更新变动条目。目录 mtime 保存跨启动的最近使用顺序。
 */
export class GlobalAnalysisCache {
  private readonly cache: AssetAnalysisCache;
  private readonly active = new Map<string, Promise<void>>();
  private io = Promise.resolve();
  private inventory?: Map<string, Usage>;
  private epoch = 0;
  private usedBytes = 0;

  constructor(
    private readonly configDir: string,
    private readonly maxBytes = 5_000_000_000,
  ) {
    this.cache = new AssetAnalysisCache(configDir, 'global');
  }

  get generation() {
    return this.epoch;
  }

  get bytes() {
    return this.inventory ? this.usedBytes : undefined;
  }

  /** 等待中的作品可独立关闭，不中断另一作品的计算。失败后释放队列让下一份素材重试。 */
  async exclusive(sha: string, signal: AbortSignal, run: () => Promise<void>) {
    let previous;
    while ((previous = this.active.get(sha))) await awaitWithAbort(previous, signal);
    signal.throwIfAborted();
    const task = run();
    this.active.set(
      sha,
      task.catch(() => {}),
    );
    try {
      await task;
    } finally {
      this.active.delete(sha);
    }
  }

  private serialize<T>(run: () => Promise<T>) {
    const task = this.io.then(run);
    this.io = task.then(
      () => {},
      () => {},
    );
    return task;
  }

  private async scan() {
    await mkdir(this.configDir, { recursive: true, mode: 0o700 });
    const root = this.cache.root();
    await mkdir(root, { recursive: true, mode: 0o700 });
    await this.cache.cleanStaging();
    const entries = new Map<string, Usage>();
    for (const name of await readdir(root)) {
      if (/^[a-f0-9]{64}$/.test(name)) entries.set(name, await measure(join(root, name)));
    }
    this.inventory = entries;
    this.usedBytes = 0;
    for (const entry of entries.values()) this.usedBytes += entry.bytes;
    await this.trim(entries);
    return entries;
  }

  private async trim(entries: Map<string, Usage>) {
    if (this.usedBytes <= this.maxBytes) return;
    const root = this.cache.root();
    for (const [sha, usage] of [...entries].sort((a, b) => a[1].lastUsed - b[1].lastUsed)) {
      await rm(join(root, sha), { recursive: true, force: true });
      entries.delete(sha);
      this.usedBytes -= usage.bytes;
      if (this.usedBytes <= this.maxBytes) break;
    }
  }

  /** 设置页打开时核对磁盘实际占用，不在工作台快照生成期间扫描文件。 */
  refresh() {
    return this.serialize(async () => {
      await this.scan();
    });
  }

  /** 立即使清空前已排队的写入失效，等在途复制退出后删除。作品内的副本和正在进行的分析不受影响。 */
  clear() {
    this.epoch++;
    return this.serialize(async () => {
      await mkdir(this.configDir, { recursive: true, mode: 0o700 });
      await rm(this.cache.root(), { recursive: true, force: true });
      this.inventory = new Map();
      this.usedBytes = 0;
    });
  }

  /** 调用方先校验作品原件。只在本地缺项时访问共享目录，命中后发布独立的作品副本。 */
  restore(input: {
    local: AssetAnalysisCache;
    sha: string;
    kind: string;
    base?: AssetUnderstanding | undefined;
    signal: AbortSignal;
  }) {
    const { local, sha, kind, base, signal } = input;
    return this.serialize(async () => {
      const entries = this.inventory ?? (await this.scan());
      const usage = entries.get(sha);
      if (!usage) return base;
      const stored = await this.cache.load(sha, undefined, signal);
      if (stored && stored.kind !== kind) return base;
      if (!stored) {
        this.usedBytes -= usage.bytes;
        entries.delete(sha);
        return base;
      }
      const path = workPath(this.cache.root(), sha);
      const now = new Date();
      await utimes(path, now, now);
      usage.lastUsed = now.getTime();
      if (!base) {
        await local.copyFrom(this.cache, stored, signal);
        return stored;
      }
      const next = supplement(base, stored);
      if (
        next.shots === base.shots &&
        next.transcript === base.transcript &&
        next.visualNote === base.visualNote
      )
        return base;
      await local.update(next, signal);
      return next;
    });
  }

  private async touchAndTrim(entries: Map<string, Usage>, sha: string): Promise<void> {
    const path = workPath(this.cache.root(), sha);
    const now = new Date();
    await utimes(path, now, now);
    const usage = await measure(path);
    this.usedBytes += usage.bytes - (entries.get(sha)?.bytes ?? 0);
    entries.set(sha, usage);
    await this.trim(entries);
  }

  /** 新条目整目录提交；补算不替换已验证的 JPEG，只原子替换清单，不丢弃别的作品已完成的转写。 */
  save(input: {
    local: AssetAnalysisCache;
    result: AssetUnderstanding;
    origins: AnalysisOrigins;
    patch?: VisualNotesPatch | undefined;
    generation: number;
    signal: AbortSignal;
  }) {
    const { local, result, origins, generation, signal } = input;
    return this.serialize(async () => {
      if (generation !== this.epoch) return;
      signal.throwIfAborted();
      const entries = this.inventory ?? (await this.scan());
      const sha = result.sha256;
      const stored = entries.has(sha) ? await this.cache.load(sha, undefined, signal) : undefined;
      if (stored && stored.kind !== result.kind) return;
      const next = shareable(result);
      if (stored) {
        let merged = supplement(stored, next, origins);
        if (input.patch) {
          const patch = hasMatchingShotBoundaries(stored, next)
            ? input.patch
            : input.patch.visualNote
              ? { visualNote: input.patch.visualNote }
              : {};
          merged = applyVisualNotes(merged, patch);
        }
        await this.cache.update(merged, signal);
      } else {
        // 作品内清单和 JPEG 可能由其他应用生成。仅有零散补算结果时不能拿它们拼出一份全局基础缓存。
        if (!hasTrustedOrigins(next, origins)) return;
        await this.cache.copyFrom(local, next, signal);
      }
      await this.touchAndTrim(entries, sha);
    });
  }
}
