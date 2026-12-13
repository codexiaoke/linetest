import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  unlinkSync,
} from 'node:fs';
import { dirname, extname } from 'node:path';
import { z } from 'zod';
import {
  CourseDocumentSchema,
  WorkDocumentSchema,
  type ProjectCover,
  type ProjectCoverKind,
  type WorkDocument,
} from '@linetest/contracts';
import { resolveTimeline } from '@linetest/core';
import { workPath } from './acp-policy.js';
import { writeFileAtomic } from './atomic-fs.js';
import { courseEpisodeDirectory, coursePath, openCourseFile } from './course-repository.js';
import type { FrameInspectorPort } from './ports.js';

const MAX_COVER_BYTES = 20 * 1024 * 1024;
const AUTO_COVER_MAX_WIDTH = 640;
const CUSTOM_FRAME_COVER_MAX_WIDTH = 1280;
const AUTO_COVER_META_PATH = '.linetest/cover-auto.meta.json';

type CoverMimeType = ProjectCover['mimeType'];

const COVER_EXTENSIONS = [
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['webp', 'image/webp'],
] as const satisfies readonly (readonly [string, CoverMimeType])[];

/** 封面图片选择器与文件校验共用的受支持格式扩展名。 */
export const COVER_IMAGE_EXTENSIONS: string[] = COVER_EXTENSIONS.map(([ext]) => ext);

const AutoCoverMetaSchema = z.strictObject({
  version: z.literal(1),
  fingerprint: z.string().min(1),
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  fileName: z.enum(['cover-auto.png', 'cover-auto.jpg']),
});

function detectCoverMime(bytes: Uint8Array): CoverMimeType | undefined {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  )
    return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return 'image/jpeg';
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
    return 'image/webp';
  return undefined;
}

function extensionForMime(mimeType: CoverMimeType): 'png' | 'jpg' | 'webp' {
  if (mimeType === 'image/jpeg') return 'jpg';
  if (mimeType === 'image/webp') return 'webp';
  return 'png';
}

/** 仅读取独立普通文件并限制大小，防止软链、硬链与超大文件破坏宿主安全边界。 */
function readManagedFile(filePath: string, maxBytes = MAX_COVER_BYTES): Buffer | undefined {
  const expected = lstatSync(filePath, { bigint: true, throwIfNoEntry: false });
  if (!expected) return undefined;
  if (!expected.isFile() || expected.nlink !== 1n || expected.size > BigInt(maxBytes))
    return undefined;
  const fd = openSync(
    filePath,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (
      !stat.isFile() ||
      stat.nlink !== 1n ||
      stat.dev !== expected.dev ||
      stat.ino !== expected.ino ||
      stat.size > BigInt(maxBytes)
    )
      return undefined;
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** 从用户显式选择的本地图片文件读取字节并核验扩展名、体积与真实文件头魔数。 */
function readUserSelectedCoverFile(filePath: string): {
  mimeType: CoverMimeType;
  bytes: Uint8Array;
} {
  const ext = extname(filePath).slice(1).toLowerCase();
  if (!COVER_IMAGE_EXTENSIONS.includes(ext))
    throw new Error('仅支持 PNG、JPG、WebP 格式的封面图片');
  const fd = openSync(filePath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  let bytes: Buffer;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('封面路径必须是普通图片文件');
    if (stat.size <= 0) throw new Error('封面图片文件为空');
    if (stat.size > MAX_COVER_BYTES) throw new Error('封面图片不能超过 20 MiB');
    bytes = readFileSync(fd);
  } finally {
    closeSync(fd);
  }
  const detected = detectCoverMime(bytes);
  if (!detected) throw new Error('无法识别该图片内容，请选择有效的 PNG、JPG 或 WebP 文件');
  return { mimeType: detected, bytes: new Uint8Array(bytes) };
}

function customCoverRelativePath(kind: ProjectCoverKind, ext: string): string {
  return kind === 'work' ? `assets/cover.${ext}` : `cover.${ext}`;
}

function resolveManagedPath(
  kind: ProjectCoverKind,
  directory: string,
  relativePath: string,
): string {
  return kind === 'work' ? workPath(directory, relativePath) : coursePath(directory, relativePath);
}

/** 选出默认封面帧：无画面/字幕片段时返回 null；优先第 0 帧，若第 0 帧留空则取首个非音频片段起始帧。 */
export function pickDefaultCoverFrame(work: WorkDocument): number | null {
  const trackKinds = new Map(work.tracks.map((track) => [track.id, track.kind] as const));
  const timeline = resolveTimeline(work);
  const visualClips = timeline.clips.filter(
    (clip) => trackKinds.get(clip.trackId) !== 'audio' && clip.endFrame > clip.startFrame,
  );
  if (!visualClips.length) return null;
  if (visualClips.some((clip) => clip.startFrame <= 0 && clip.endFrame > 0)) return 0;
  return Math.min(...visualClips.map((clip) => clip.startFrame));
}

function computeCoverFingerprint(
  directory: string,
  manifestBytes: Buffer,
  work: WorkDocument,
  frameIndex: number,
): string {
  const hash = createHash('sha256');
  hash.update('v2\0');
  hash.update(manifestBytes);
  hash.update('\0' + String(frameIndex) + '\0' + work.aspectRatio);
  const scenePaths = new Set<string>();
  for (const track of work.tracks) {
    for (const clip of track.clips) {
      const payload = clip.takes.find((take) => take.id === clip.activeTakeId)?.payload;
      if (payload?.kind === 'custom_scene') scenePaths.add(payload.path);
    }
  }
  for (const scenePath of [...scenePaths].sort()) {
    try {
      const file = workPath(directory, scenePath);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      hash.update(
        `\0${scenePath}:${stat?.isFile() ? `${stat.size}:${Math.trunc(stat.mtimeMs)}` : 'missing'}`,
      );
    } catch {
      hash.update(`\0${scenePath}:invalid`);
    }
  }
  return hash.digest('hex');
}

async function encodeThumbnail(
  pngBytes: Buffer,
  maxWidth: number,
  preferJpeg: boolean,
): Promise<{ mimeType: 'image/png' | 'image/jpeg'; bytes: Uint8Array<ArrayBuffer> }> {
  try {
    const electron = await import('electron');
    const nativeImage = electron.nativeImage;
    if (nativeImage && typeof nativeImage.createFromBuffer === 'function') {
      let image = nativeImage.createFromBuffer(pngBytes);
      if (!image.isEmpty()) {
        const size = image.getSize();
        if (size.width > maxWidth) {
          image = image.resize({ width: maxWidth, quality: 'good' });
        }
        if (preferJpeg) {
          const jpeg = image.toJPEG(88);
          if (jpeg.length > 0) return { mimeType: 'image/jpeg', bytes: new Uint8Array(jpeg) };
        }
        const png = image.toPNG();
        if (png.length > 0) return { mimeType: 'image/png', bytes: new Uint8Array(png) };
      }
    }
  } catch {
    // 非 Electron 测试环境无 nativeImage，直接保留离屏器返回的 PNG 字节。
  }
  return { mimeType: 'image/png', bytes: new Uint8Array(pngBytes) };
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
        const target = resolveManagedPath(kind, directory, customCoverRelativePath(kind, ext));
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
        const target = resolveManagedPath(kind, directory, customCoverRelativePath(kind, ext));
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
    const target = resolveManagedPath(kind, directory, customCoverRelativePath(kind, ext));
    mkdirSync(dirname(target), { recursive: true });
    writeFileAtomic(target, bytes);
    for (const [otherExt] of COVER_EXTENSIONS) {
      if (otherExt === ext) continue;
      try {
        const stale = resolveManagedPath(kind, directory, customCoverRelativePath(kind, otherExt));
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
        const target = resolveManagedPath(kind, directory, customCoverRelativePath(kind, ext));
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
    if (custom) return custom;
    if (kind === 'course') return this.readCourseDefaultCover(directory);
    return this.readWorkFirstFrameCover(directory);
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
      if (cover) return { ...cover, source: 'first_frame' };
    }
    return null;
  }

  private async readWorkFirstFrameCover(directory: string): Promise<ProjectCover | null> {
    let root: string;
    let manifestBytes: Buffer;
    let work: WorkDocument;
    try {
      root = realpathSync.native(directory);
      const manifestPath = workPath(root, 'linetest.json');
      const raw = readManagedFile(manifestPath);
      if (!raw) return null;
      manifestBytes = raw;
      work = WorkDocumentSchema.parse(JSON.parse(raw.toString('utf8')));
    } catch {
      return null;
    }

    const frameIndex = pickDefaultCoverFrame(work);
    if (frameIndex === null) return null;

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
      const detected = detectCoverMime(imageBytes);
      if (detected !== meta.mimeType) return undefined;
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
      try {
        const result = await this.options.frames.inspect(
          work,
          { frameIndices: [frameIndex], aspectRatio: work.aspectRatio },
          this.options.signal,
          root,
        );
        const first = result.frames[0];
        // 缺少素材帧时使用首页的中性占位，不把临时提示烙进封面缓存。
        if (
          !first?.image?.data ||
          first.issues.some((issue) => issue.kind === 'media_decode_failed')
        )
          return null;
        const pngBytes = Buffer.from(first.image.data, 'base64');
        const encoded = await encodeThumbnail(pngBytes, AUTO_COVER_MAX_WIDTH, true);
        const fileName = encoded.mimeType === 'image/jpeg' ? 'cover-auto.jpg' : 'cover-auto.png';
        const cacheDir = workPath(root, '.linetest');
        mkdirSync(cacheDir, { recursive: true });
        writeFileAtomic(workPath(root, '.linetest/' + fileName), encoded.bytes);
        writeFileAtomic(
          workPath(root, AUTO_COVER_META_PATH),
          JSON.stringify(
            {
              version: 1,
              fingerprint,
              mimeType: encoded.mimeType,
              fileName,
            },
            null,
            2,
          ),
        );
        return { mimeType: encoded.mimeType, bytes: encoded.bytes, source: 'first_frame' };
      } catch {
        return null;
      }
    };
    const next = this.queue.then(run, run);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}
