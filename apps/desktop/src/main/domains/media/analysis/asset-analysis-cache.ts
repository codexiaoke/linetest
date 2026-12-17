import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { AssetUnderstandingSchema, type AssetUnderstanding } from '@linetest/contracts';
import { workPath } from '../../../infra/acp-policy.js';
import { writeFileAtomic } from '../../../infra/atomic-fs.js';
import type { ShotKeyframe } from '../engine/index.js';
import { parseJpegDimensions } from '../engine/keyframe-extractor.js';
import { COMPOSITION_REVISION } from '../engine/types.js';
import { QUALITY_REVISION } from '../engine/shot-quality.js';

export const ANALYZER_REVISION = 2;

// 只在读取缓存时容忍质量、构图子项损坏。基础字段仍严格校验，写回时也必须满足完整契约。
const cachedShot = AssetUnderstandingSchema.shape.shots.element;
const cachedUnderstanding = AssetUnderstandingSchema.safeExtend({
  composition: AssetUnderstandingSchema.shape.composition.catch(undefined),
  compositionRevision: AssetUnderstandingSchema.shape.compositionRevision.catch(undefined),
  qualityRevision: AssetUnderstandingSchema.shape.qualityRevision.catch(undefined),
  shots: z.array(
    cachedShot.safeExtend({
      quality: cachedShot.shape.quality.catch(undefined),
      composition: cachedShot.shape.composition.catch(undefined),
    }),
  ),
});

/** 目录名仅用于定位，读取时必须核对完整指纹、版本和每张 JPEG。 */
export class AssetAnalysisCache {
  constructor(
    private readonly directory: string,
    private readonly scope: 'work' | 'global' = 'work',
  ) {}

  /** 复用宿主的真实祖先路径校验，全局目录也不允许透过链接跨出配置目录。 */
  root() {
    return this.path('');
  }

  private path(name: string, file = '') {
    return workPath(
      this.directory,
      join(this.scope === 'work' ? '.linetest/analysis' : 'cache/analysis', name, file),
    );
  }

  /** 碰撞后完整指纹目录优先，即使占用短前缀的老缓存后来被移除也能命中。 */
  private async name(sha: string) {
    if (this.scope === 'global') return sha;
    try {
      await lstat(this.path(sha));
      return sha;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return sha.slice(0, 16);
    }
  }

  /** 作品打开时回收上次中断的同卷暂存目录，保留正式缓存。 */
  async cleanStaging() {
    const parent = this.path('');
    const entries = await readdir(parent, { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      },
    );
    for (const entry of entries)
      if (entry.isDirectory() && entry.name.startsWith('.building-'))
        await rm(this.path(entry.name), { recursive: true, force: true });
  }

  /** 在目标缓存内独占暂存派生文件；只有完成核验的理解结果会从这里整体发布。 */
  async stage() {
    const parent = this.path('');
    await mkdir(parent, { recursive: true });
    return mkdtemp(join(parent, '.building-'));
  }

  /** 打开缓存文件时拒绝链接和非常规文件，防止把作品外文件带进图片回执。 */
  private async read(name: string, file: string) {
    const path = this.path(name, file);
    const before = await lstat(path);
    if (!before.isFile() || before.nlink !== 1) throw new Error('理解缓存文件身份无效');
    const handle = await open(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || before.dev !== stat.dev || before.ino !== stat.ino)
        throw new Error('理解缓存文件已变化');
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  }

  async describeFrames(frames: readonly ShotKeyframe[], signal: AbortSignal) {
    const keys: AssetUnderstanding['keyframes'] = [];
    for (const frame of frames) {
      const bytes = await readFile(frame.path, { signal });
      keys.push({
        shotIndex: frame.shotIndex,
        tick: frame.tick,
        file: 'keyframes/' + basename(frame.path),
        sha256: createHash('sha256').update(bytes).digest('hex'),
      });
    }
    return keys;
  }

  async frame(sha: string, key: AssetUnderstanding['keyframes'][number]) {
    const bytes = await this.read(await this.name(sha), key.file);
    if (createHash('sha256').update(bytes).digest('hex') !== key.sha256)
      throw new Error('关键帧指纹不符');
    parseJpegDimensions(bytes);
    return bytes;
  }

  private async manifest(name: string): Promise<unknown> {
    return JSON.parse((await this.read(name, 'understanding.json')).toString());
  }

  private foreign(data: unknown, sha: string) {
    return (
      typeof data === 'object' &&
      data !== null &&
      'sha256' in data &&
      typeof data.sha256 === 'string' &&
      /^[a-f0-9]{64}$/.test(data.sha256) &&
      data.sha256 !== sha
    );
  }

  private stripOutdatedVisualRevisions(result: AssetUnderstanding): void {
    // 整组失效，不能让旧版本或不完整的档位参与本次选镜。
    if (
      result.qualityRevision !== QUALITY_REVISION ||
      result.shots.some((s) => !s.quality || !s.usableRanges)
    ) {
      delete result.qualityRevision;
      for (const shot of result.shots) {
        delete shot.quality;
        delete shot.usableRanges;
      }
    }
    if (
      result.compositionRevision !== COMPOSITION_REVISION ||
      (result.kind === 'image' && !result.composition) ||
      result.shots.some((s) => !s.composition)
    ) {
      delete result.compositionRevision;
      delete result.composition;
      for (const shot of result.shots) delete shot.composition;
    }
  }

  private isFatalReadError(error: unknown): boolean {
    const code = (error as NodeJS.ErrnoException).code;
    return Boolean(code && !['ENOENT', 'ENOTDIR', 'ELOOP'].includes(code));
  }

  /** 重算只清理本指纹的缓存；同前缀的其他内容即使版本过旧也保留。 */
  async load(sha: string, kind: string | undefined, signal: AbortSignal, invalidate = false) {
    const name = await this.name(sha);
    try {
      const data = await this.manifest(name);
      if (this.foreign(data, sha) && this.scope === 'work') return undefined;
      const result = cachedUnderstanding.parse(data);
      // 旧登记可能按扩展名误判流类型。它无权作废同指纹另一类型的有效缓存。
      if (kind && result.kind !== kind) return undefined;
      if (invalidate || result.sha256 !== sha || result.analyzerRevision !== ANALYZER_REVISION)
        throw new Error('理解缓存过期');
      for (const key of result.keyframes) {
        signal.throwIfAborted();
        await this.frame(sha, key);
      }
      this.stripOutdatedVisualRevisions(result);
      return result;
    } catch (error) {
      signal.throwIfAborted();
      // 暂时性磁盘/权限错误交给重试；只丢弃可重建的坏缓存。
      if (this.isFatalReadError(error)) throw error;
      await rm(this.path(name), { recursive: true, force: true });
      return undefined;
    }
  }

  async publish(
    staging: string,
    result: AssetUnderstanding,
    keyframesDir: string | undefined,
    signal: AbortSignal,
  ) {
    if (keyframesDir) await rename(keyframesDir, join(staging, 'keyframes'));
    this.write(join(staging, 'understanding.json'), result, signal);
    signal.throwIfAborted();
    if (this.scope === 'global') return rename(staging, this.path(result.sha256));
    const prefix = result.sha256.slice(0, 16);
    const data = await this.manifest(prefix).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    const name = this.foreign(data, result.sha256) ? result.sha256 : prefix;
    signal.throwIfAborted();
    await rename(staging, this.path(name));
  }

  /** 只复制契约内且已核验的字节，不复制原件、附带文件或链接。暂存和提交始终在目标卷内。 */
  async copyFrom(source: AssetAnalysisCache, result: AssetUnderstanding, signal: AbortSignal) {
    const staging = await this.stage();
    try {
      if (result.keyframes.length) await mkdir(join(staging, 'keyframes'));
      for (const key of result.keyframes) {
        signal.throwIfAborted();
        const bytes = await source.frame(result.sha256, key);
        await writeFile(workPath(staging, key.file), bytes, { flag: 'wx', mode: 0o600, signal });
      }
      await this.publish(staging, result, undefined, signal);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  async update(result: AssetUnderstanding, signal: AbortSignal) {
    const name = await this.name(result.sha256);
    // 更新既有结果不能占用别的指纹的目录。
    if (this.foreign(await this.manifest(name), result.sha256))
      throw new Error('理解缓存指纹已变化');
    this.write(this.path(name, 'understanding.json'), result, signal);
  }

  private write(path: string, result: AssetUnderstanding, signal: AbortSignal) {
    writeFileAtomic(path, JSON.stringify(AssetUnderstandingSchema.parse(result)), {
      beforeRename: () => signal.throwIfAborted(),
    });
  }
}
