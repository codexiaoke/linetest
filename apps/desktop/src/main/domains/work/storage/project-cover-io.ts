import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { extname } from 'node:path';
import type { ProjectCover, ProjectCoverKind, WorkDocument } from '@linetest/contracts';
import { workPath } from '../../../infra/acp-policy.js';
import { coursePath } from './course-repository.js';

export const MAX_COVER_BYTES = 20 * 1024 * 1024;
export const AUTO_COVER_MAX_WIDTH = 640;
export const CUSTOM_FRAME_COVER_MAX_WIDTH = 1280;
export const AUTO_COVER_META_PATH = '.linetest/cover-auto.meta.json';

export type CoverMimeType = ProjectCover['mimeType'];

export const COVER_EXTENSIONS = [
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['webp', 'image/webp'],
] as const satisfies readonly (readonly [string, CoverMimeType])[];

/** 封面图片选择器与文件校验共用的受支持格式扩展名。 */
export const COVER_IMAGE_EXTENSIONS: string[] = COVER_EXTENSIONS.map(([ext]) => ext);

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const JPEG_MAGIC = [0xff, 0xd8, 0xff] as const;
const RIFF_MAGIC = [0x52, 0x49, 0x46, 0x46] as const;
const WEBP_MAGIC = [0x57, 0x45, 0x42, 0x50] as const;

function matchesBytes(bytes: Uint8Array, offset: number, expected: readonly number[]): boolean {
  if (bytes.length < offset + expected.length) return false;
  return expected.every((byte, idx) => bytes[offset + idx] === byte);
}

export function detectCoverMime(bytes: Uint8Array): CoverMimeType | undefined {
  if (matchesBytes(bytes, 0, PNG_MAGIC)) return 'image/png';
  if (matchesBytes(bytes, 0, JPEG_MAGIC)) return 'image/jpeg';
  if (matchesBytes(bytes, 0, RIFF_MAGIC) && matchesBytes(bytes, 8, WEBP_MAGIC)) return 'image/webp';
  return undefined;
}

export function extensionForMime(mimeType: CoverMimeType): 'png' | 'jpg' | 'webp' {
  if (mimeType === 'image/jpeg') return 'jpg';
  if (mimeType === 'image/webp') return 'webp';
  return 'png';
}

export function customCoverRelativePath(kind: ProjectCoverKind, ext: string): string {
  return kind === 'work' ? `assets/cover.${ext}` : `cover.${ext}`;
}

export function resolveManagedCoverPath(
  kind: ProjectCoverKind,
  directory: string,
  relativePath: string,
): string {
  return kind === 'work' ? workPath(directory, relativePath) : coursePath(directory, relativePath);
}

/** 仅读取独立普通文件并限制大小，防止软链、硬链与超大文件破坏宿主安全边界。 */
export function readManagedFile(filePath: string, maxBytes = MAX_COVER_BYTES): Buffer | undefined {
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
export function readUserSelectedCoverFile(filePath: string): {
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

export function computeCoverFingerprint(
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

export async function encodeThumbnail(
  pngBytes: Buffer,
  maxWidth: number,
  preferJpeg: boolean,
): Promise<{ mimeType: 'image/png' | 'image/jpeg'; bytes: Uint8Array<ArrayBuffer> }> {
  const fallback = { mimeType: 'image/png' as const, bytes: new Uint8Array(pngBytes) };
  try {
    const { nativeImage } = await import('electron');
    if (!nativeImage || typeof nativeImage.createFromBuffer !== 'function') return fallback;
    let image = nativeImage.createFromBuffer(pngBytes);
    if (image.isEmpty()) return fallback;
    if (image.getSize().width > maxWidth)
      image = image.resize({ width: maxWidth, quality: 'good' });
    if (preferJpeg) {
      const jpeg = image.toJPEG(88);
      if (jpeg.length > 0) return { mimeType: 'image/jpeg', bytes: new Uint8Array(jpeg) };
    }
    const png = image.toPNG();
    return png.length > 0 ? { mimeType: 'image/png', bytes: new Uint8Array(png) } : fallback;
  } catch {
    // 非 Electron 测试环境无 nativeImage，直接保留离屏器返回的 PNG 字节。
    return fallback;
  }
}
