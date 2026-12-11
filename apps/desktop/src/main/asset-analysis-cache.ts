import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { AssetUnderstandingSchema, type AssetUnderstanding } from '@linetest/contracts';
import { workPath } from './acp-policy.js';
import { writeFileAtomic } from './atomic-fs.js';
import type { ShotKeyframe } from './media-analysis/index.js';
import { parseJpegDimensions } from './media-analysis/keyframe-extractor.js';

export const ANALYZER_REVISION = 1;

/** 目录名仅用于定位，读取时必须核对完整指纹、版本和每张 JPEG。 */
export class AssetAnalysisCache {
  constructor(private readonly directory: string) {}

  private path(sha: string, file = '') {
    return workPath(this.directory, join('.linetest/analysis', sha.slice(0, 16), file));
  }

  /** 在同卷暂存整组关键帧，成功后才发布；中断不会留下可命中的半份结果。 */
  async stage(sha: string) {
    const parent = dirname(this.path(sha));
    await mkdir(parent, { recursive: true });
    return mkdtemp(join(parent, '.building-'));
  }

  /** 打开缓存文件时拒绝链接和非常规文件，防止把作品外文件带进图片回执。 */
  private async read(sha: string, file: string) {
    const path = this.path(sha, file);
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
    const bytes = await this.read(sha, key.file);
    if (createHash('sha256').update(bytes).digest('hex') !== key.sha256)
      throw new Error('关键帧指纹不符');
    parseJpegDimensions(bytes);
    return bytes;
  }

  async load(sha: string, kind: string, signal: AbortSignal) {
    try {
      const result = AssetUnderstandingSchema.parse(
        JSON.parse((await this.read(sha, 'understanding.json')).toString()),
      );
      if (
        result.sha256 !== sha ||
        result.kind !== kind ||
        result.analyzerRevision !== ANALYZER_REVISION
      )
        throw new Error('理解缓存过期');
      for (const key of result.keyframes) {
        signal.throwIfAborted();
        await this.frame(sha, key);
      }
      return result;
    } catch (error) {
      signal.throwIfAborted();
      // 暂时性磁盘/权限错误交给重试；只丢弃可重建的坏缓存。
      const code = (error as NodeJS.ErrnoException).code;
      if (code && !['ENOENT', 'ENOTDIR', 'ELOOP'].includes(code)) throw error;
      await rm(this.path(sha), { recursive: true, force: true });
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
    await rename(staging, this.path(result.sha256));
  }

  update(result: AssetUnderstanding, signal: AbortSignal) {
    this.write(this.path(result.sha256, 'understanding.json'), result, signal);
  }

  private write(path: string, result: AssetUnderstanding, signal: AbortSignal) {
    writeFileAtomic(path, JSON.stringify(AssetUnderstandingSchema.parse(result)), {
      beforeRename: () => signal.throwIfAborted(),
    });
  }
}
