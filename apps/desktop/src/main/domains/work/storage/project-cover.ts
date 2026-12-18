import { closeSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import {
  CourseDocumentSchema,
  WorkDocumentSchema,
  type ProjectCover,
  type ProjectCoverKind,
  type WorkDocument,
} from '@linetest/contracts';
import { resolveTimeline, timelineDuration } from '@linetest/core';
import { workPath } from '../../../infra/acp-policy.js';
import { writeFileAtomic } from '../../../infra/atomic-fs.js';
import type { FrameInspectorPort } from '../../../infra/ports.js';
import { courseEpisodeDirectory, coursePath, openCourseFile } from './course-repository.js';
import {
  AUTO_COVER_MAX_WIDTH,
  AUTO_COVER_META_PATH,
  COVER_EXTENSIONS,
  COVER_IMAGE_EXTENSIONS,
  CUSTOM_FRAME_COVER_MAX_WIDTH,
  MAX_COVER_BYTES,
  computeCoverFingerprint,
  customCoverRelativePath,
  detectCoverMime,
  encodeThumbnail,
  extensionForMime,
  readManagedFile,
  readUserSelectedCoverFile,
  resolveManagedCoverPath,
  type CoverMimeType,
} from './project-cover-io.js';

export { COVER_IMAGE_EXTENSIONS };

const AutoCoverMetaSchema = z.strictObject({
  version: z.literal(1),
  fingerprint: z.string().min(1),
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  fileName: z.enum(['cover-auto.png', 'cover-auto.jpg']),
});

/** 选出默认封面帧：无画面/字幕片段时返回 null；优先第 0 帧，若第 0 帧留空则取首个非音频片段起始帧。 */
export function pickDefaultCoverFrame(
  work: WorkDocument,
  timeline = resolveTimeline(work),
): number | null {
  const trackKinds = new Map(work.tracks.map((track) => [track.id, track.kind] as const));
  const visualClips = timeline.clips.filter(
    (clip) => trackKinds.get(clip.trackId) !== 'audio' && clip.endFrame > clip.startFrame,
  );
  if (!visualClips.length) return null;
  if (visualClips.some((clip) => clip.startFrame <= 0 && clip.endFrame > 0)) return 0;
  return Math.min(...visualClips.map((clip) => clip.startFrame));
}

export interface ProjectCoverServiceOptions {
  frames: FrameInspectorPort;
  signal: AbortSignal;
}

/**
 * 统一管理单集作品与系列课程的封面读取、自定义落盘和默认首帧缓存。
 * 规则：优先返回自定义封面；无自定义封面时，单集作品按内容指纹缓存第一帧，
 * 系列课程自动回退至首个有效课节的封面；所有离屏首帧生成串行排队避免资源抖动。
 */
export class ProjectCoverService {
  private queue: Promise<void> = Promise.resolve();
  private readonly inFlight = new Map<string, Promise<ProjectCover | null>>();

  constructor(private readonly options: ProjectCoverServiceOptions) {}

  /** 检查目标作品或课程是否已存在有效的自定义封面文件。 */
  hasCustomCover(kind: ProjectCoverKind, directory: string): boolean {
    try {
      for (const [ext] of COVER_EXTENSIONS) {
        const target = resolveManagedCoverPath(kind, directory, customCoverRelativePath(kind, ext));
        const stat = lstatSync(target, { bigint: true, throwIfNoEntry: false });
        if (
          stat?.isFile() &&
          stat.nlink === 1n &&
          stat.size > 0n &&
          stat.size <= BigInt(MAX_COVER_BYTES)
        )
          return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  /** 读取已保存的自定义封面；不存在或损坏时返回 undefined。 */
  readCustomCover(kind: ProjectCoverKind, directory: string): ProjectCover | undefined {
    try {
      for (const [ext] of COVER_EXTENSIONS) {
        const target = resolveManagedCoverPath(kind, directory, customCoverRelativePath(kind, ext));
        const bytes = readManagedFile(target);
        if (!bytes) continue;
        const mimeType = detectCoverMime(bytes);
        if (!mimeType) continue;
        return { mimeType, bytes: new Uint8Array(bytes), source: 'custom' };
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  /** 从用户选择的图片文件保存自定义封面，并清理其他扩展名的旧封面。 */
  setCustomCoverFromFile(kind: ProjectCoverKind, directory: string, sourceFilePath: string): void {
    const { mimeType, bytes } = readUserSelectedCoverFile(sourceFilePath);
    this.writeCustomCoverBytes(kind, directory, bytes, mimeType);
  }

  /** 将渲染好的单帧 PNG（如“将当前帧设为封面”）缩放并保存为自定义封面。 */
  async setCustomCoverFromFramePng(
    kind: ProjectCoverKind,
    directory: string,
    pngBytes: Buffer,
  ): Promise<void> {
    if (!detectCoverMime(pngBytes)) throw new Error('渲染帧图像无效，无法设为封面');
    const encoded = await encodeThumbnail(pngBytes, CUSTOM_FRAME_COVER_MAX_WIDTH, false);
    this.writeCustomCoverBytes(kind, directory, encoded.bytes, encoded.mimeType);
  }

  private writeCustomCoverBytes(
    kind: ProjectCoverKind,
    directory: string,
    bytes: Uint8Array,
    mimeType: CoverMimeType,
  ): void {
    const ext = extensionForMime(mimeType);
    const target = resolveManagedCoverPath(kind, directory, customCoverRelativePath(kind, ext));
    mkdirSync(dirname(target), { recursive: true });
    writeFileAtomic(target, bytes);
    for (const [otherExt] of COVER_EXTENSIONS) {
      if (otherExt === ext) continue;
      try {
        const stale = resolveManagedCoverPath(
          kind,
          directory,
          customCoverRelativePath(kind, otherExt),
        );
        const stat = lstatSync(stale, { throwIfNoEntry: false });
        if (stat?.isFile() && stat.nlink === 1) unlinkSync(stale);
      } catch {
        // 清理旧扩展名失败不影响新封面生效。
      }
    }
  }

  /** 清除自定义封面，使项目恢复回退默认第一帧。 */
  clearCustomCover(kind: ProjectCoverKind, directory: string): boolean {
    let removed = false;
    for (const [ext] of COVER_EXTENSIONS) {
      try {
        const target = resolveManagedCoverPath(kind, directory, customCoverRelativePath(kind, ext));
        const stat = lstatSync(target, { throwIfNoEntry: false });
        if (stat?.isFile() && stat.nlink === 1) {
          unlinkSync(target);
          removed = true;
        }
      } catch {
        // 忽略单个无效残留项，尽量清除其余扩展名。
      }
    }
    return removed;
  }

  /** 读取单集作品或系列课程封面：自定义优先，缺省取首帧并缓存；空项目或缺失目录返回 null。 */
  async readCover(kind: ProjectCoverKind, directory: string): Promise<ProjectCover | null> {
    const custom = this.readCustomCover(kind, directory);
    if (kind === 'course') return custom ?? this.readCourseDefaultCover(directory);
    return this.readWorkCover(directory, custom);
  }

  private async readCourseDefaultCover(courseDir: string): Promise<ProjectCover | null> {
    let episodeDirs: string[];
    try {
      const manifestPath = coursePath(courseDir, 'linetest-course.json');
      const fd = openCourseFile(manifestPath);
      let raw: Buffer;
      try {
        raw = readFileSync(fd);
      } finally {
        closeSync(fd);
      }
      const course = CourseDocumentSchema.parse(JSON.parse(raw.toString('utf8')));
      episodeDirs = [...course.episodes]
        .sort((a, b) => a.order - b.order)
        .flatMap((episode) => {
          try {
            const dir = courseEpisodeDirectory(courseDir, episode.relativeDir);
            return lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ? [dir] : [];
          } catch {
            return [];
          }
        });
    } catch {
      return null;
    }
    for (const episodeDir of episodeDirs) {
      if (this.options.signal.aborted) return null;
      const cover = await this.readCover('work', episodeDir);
      if (cover) return { bytes: cover.bytes, mimeType: cover.mimeType, source: 'first_frame' };
    }
    return null;
  }

  /** 封面与时长共用一次清单解析。清单损坏时，用户指定的图片仍可用。 */
  private async readWorkCover(
    directory: string,
    custom?: ProjectCover,
  ): Promise<ProjectCover | null> {
    try {
      const root = realpathSync.native(directory);
      const raw = readManagedFile(workPath(root, 'linetest.json'));
      if (!raw) return custom ?? null;
      const work = WorkDocumentSchema.parse(JSON.parse(raw.toString('utf8')));
      const timeline = resolveTimeline(work);
      const durationTicks = timelineDuration(timeline);
      if (custom) return { ...custom, durationTicks };
      const frame = pickDefaultCoverFrame(work, timeline);
      if (frame === null) return null;
      const cover = await this.firstFrame(root, raw, work, frame);
      return cover && { ...cover, durationTicks };
    } catch {
      return custom ?? null;
    }
  }

  private async firstFrame(
    root: string,
    manifestBytes: Buffer,
    work: WorkDocument,
    frameIndex: number,
  ) {
    const fingerprint = computeCoverFingerprint(root, manifestBytes, work, frameIndex);
    const cached = this.readCachedAutoCover(root, fingerprint);
    if (cached) return cached;

    const dedupeKey = root + '\0' + fingerprint;
    const existing = this.inFlight.get(dedupeKey);
    if (existing) return existing;

    const task = this.enqueueAutoCover(root, work, frameIndex, fingerprint).finally(() => {
      if (this.inFlight.get(dedupeKey) === task) this.inFlight.delete(dedupeKey);
    });
    this.inFlight.set(dedupeKey, task);
    return task;
  }

  private readCachedAutoCover(root: string, fingerprint: string): ProjectCover | undefined {
    try {
      const metaRaw = readManagedFile(workPath(root, AUTO_COVER_META_PATH), 64 * 1024);
      if (!metaRaw) return undefined;
      const meta = AutoCoverMetaSchema.parse(JSON.parse(metaRaw.toString('utf8')));
      if (meta.fingerprint !== fingerprint) return undefined;
      const imageBytes = readManagedFile(workPath(root, '.linetest/' + meta.fileName));
      if (!imageBytes) return undefined;
      if (detectCoverMime(imageBytes) !== meta.mimeType) return undefined;
      return { mimeType: meta.mimeType, bytes: new Uint8Array(imageBytes), source: 'first_frame' };
    } catch {
      return undefined;
    }
  }

  private enqueueAutoCover(
    root: string,
    work: WorkDocument,
    frameIndex: number,
    fingerprint: string,
  ): Promise<ProjectCover | null> {
    const run = async (): Promise<ProjectCover | null> => {
      if (this.options.signal.aborted) return null;
      // 排队期间可能已被先完成任务写入缓存，或用户刚设置了自定义封面。
      const customNow = this.readCustomCover('work', root);
      if (customNow) return customNow;
      const cachedNow = this.readCachedAutoCover(root, fingerprint);
      if (cachedNow) return cachedNow;
      return this.renderAndCacheAutoCover(root, work, frameIndex, fingerprint);
    };
    const next = this.queue.then(run, run);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async renderAndCacheAutoCover(
    root: string,
    work: WorkDocument,
    frameIndex: number,
    fingerprint: string,
  ): Promise<ProjectCover | null> {
    try {
      const result = await this.options.frames.inspect(
        work,
        { frameIndices: [frameIndex], aspectRatio: work.aspectRatio },
        this.options.signal,
        root,
      );
      const first = result.frames[0];
      // 缺少素材帧时使用首页的中性占位，不把临时提示烙进封面缓存。
      if (!first?.image?.data || first.issues.some((i) => i.kind === 'media_decode_failed'))
        return null;
      const pngBytes = Buffer.from(first.image.data, 'base64');
      const encoded = await encodeThumbnail(pngBytes, AUTO_COVER_MAX_WIDTH, true);
      const fileName = encoded.mimeType === 'image/jpeg' ? 'cover-auto.jpg' : 'cover-auto.png';
      mkdirSync(workPath(root, '.linetest'), { recursive: true });
      writeFileAtomic(workPath(root, '.linetest/' + fileName), encoded.bytes);
      writeFileAtomic(
        workPath(root, AUTO_COVER_META_PATH),
        JSON.stringify({ version: 1, fingerprint, mimeType: encoded.mimeType, fileName }, null, 2),
      );
      return { mimeType: encoded.mimeType, bytes: encoded.bytes, source: 'first_frame' };
    } catch {
      return null;
    }
  }
}
