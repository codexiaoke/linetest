import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { basename, dirname, extname, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import {
  createMediaClip,
  mediaTrackKind,
  privateAudioSource,
  TICKS_PER_SECOND,
  WorkAssetPathSchema,
  type AssetRecord,
  type DesktopRequest,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import type { PluginMedia } from '@linetest/plugin-sdk';
import { workPath } from './acp-policy.js';
import { createFileAtomic } from './atomic-fs.js';
import { AppConfigStore } from './config-store.js';
import { findVerifiedFfprobe, type VerifiedFfmpeg } from './ffmpeg-bin.js';
import { parseHmsTimestampSeconds } from './media-analysis/ffmpeg-runner.js';
import { wavFileDuration } from './wav.js';

const run = promisify(execFile);
const mediaTypes = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
} as const;

/** 导入框、素材登记和只读窄桥共用一组允许的本地媒体格式。 */
export const MEDIA_EXTENSIONS = Object.keys(mediaTypes);
/** 由媒体扩展名解析容器类型；历史作品可含尚未接通的其他格式。 */
export function mediaMime(path: string) {
  const ext = extname(path).slice(1).toLowerCase();
  if (Object.hasOwn(mediaTypes, ext)) return mediaTypes[ext as keyof typeof mediaTypes];
}

function requireMediaMime(path: string) {
  const mime = mediaMime(path);
  if (!mime) throw new Error('不支持此素材格式：' + extname(path));
  return mime;
}

/** 主进程根据清单定位文件；归档项不能通过链接越过作品目录。 */
function registeredMediaPath(directory: string, asset: AssetRecord) {
  const file =
    asset.location.kind === 'archived'
      ? workPath(directory, asset.location.path)
      : asset.location.path;
  if (!statSync(file, { throwIfNoEntry: false })?.isFile())
    throw new Error('素材文件不存在或不是普通文件');
  return file;
}

/** 只从已解析的登记项读取原件，复核指纹，防止文件被替换后传出无关内容。 */
export async function readAssetBytes(directory: string, asset: AssetRecord, signal?: AbortSignal) {
  const archived = asset.location.kind === 'archived';
  const file = archived
    ? workPath(directory, asset.location.path)
    : registeredMediaPath(directory, asset);
  const expected = archived ? lstatSync(file, { bigint: true, throwIfNoEntry: false }) : undefined;
  if (archived && !expected) throw new Error('素材文件不存在');
  if (expected && (!expected.isFile() || expected.nlink !== 1n))
    throw new Error('归档素材必须是独立普通文件');
  const mimeType = requireMediaMime(file);
  const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);
  const handle = await open(file, archived ? flags | (constants.O_NOFOLLOW ?? 0) : flags);
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile()) throw new Error('素材必须是普通文件');
    // 在同一描述符上确认归档文件身份和链接数，再读取并复核指纹。
    if (expected && (stat.nlink !== 1n || stat.dev !== expected.dev || stat.ino !== expected.ino))
      throw new Error('读取期间归档素材已变化');
    const bytes = await handle.readFile({ signal });
    if (createHash('sha256').update(bytes).digest('hex') !== asset.sha256)
      throw new Error('素材内容与登记指纹不符：' + asset.id);
    return { mimeType, bytes };
  } finally {
    await handle.close();
  }
}

const streamInfo = z.object({
  start_time: z.string().optional(),
  duration: z.string().optional(),
});
const probeInfo = z.object({
  format: streamInfo.extend({ format_name: z.string().optional() }).optional(),
  streams: z.array(
    streamInfo.extend({
      codec_type: z.string(),
      tags: z.object({ DURATION: z.string().optional() }).optional(),
      disposition: z.object({ attached_pic: z.number().optional() }).optional(),
    }),
  ),
});

function positiveTicks(seconds: number) {
  const ticks = Math.round(seconds * TICKS_PER_SECOND);
  return Number.isSafeInteger(ticks) && ticks > 0 ? ticks : undefined;
}

/** 一次探测同时读取真实流类型、容器时长和视频终点。封面图片不算视频，音轨尾巴不算画面。 */
export async function probeMedia(path: string, signal?: AbortSignal, ffmpeg?: VerifiedFfmpeg) {
  if (extname(path).toLowerCase() === '.wav') {
    try {
      return {
        kind: 'audio' as const,
        durationTicks: wavFileDuration(path),
        videoEndTick: undefined,
      };
    } catch {
      /* 压缩 WAV 继续交给合规的探测器。 */
    }
  }
  try {
    let preferred: VerifiedFfmpeg | string | undefined = ffmpeg;
    if (!preferred) {
      try {
        preferred = new AppConfigStore().read().ffmpegPath;
      } catch {
        // 配置不可读时仍可探测随包版本。
      }
    }
    const probe = await findVerifiedFfprobe(preferred, signal);
    if (!probe) return undefined;
    const { stdout } = await run(
      probe.command,
      [
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-show_entries',
        'format=format_name,duration,start_time:stream=codec_type,duration,start_time:stream_disposition=attached_pic:stream_tags=DURATION',
        '-of',
        'json',
        path,
      ],
      { env: probe.env, timeout: 5000, killSignal: 'SIGKILL', signal },
    );
    const { format, streams } = probeInfo.parse(JSON.parse(stdout));
    const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
    const audio = streams.some((s) => s.codec_type === 'audio');
    const kind = video ? ('video' as const) : audio ? ('audio' as const) : undefined;
    // FFmpeg 默认以容器起点归零，首帧前的空白仍须计入源时间轴。
    const start = Number(format?.start_time ?? 0);
    const lead = Math.max(0, Number(video?.start_time ?? 0) - start);
    // WebM 的容器时长与轨道 DURATION 标签记录的是结束时间戳，流 duration 常缺失。
    // 换算到与代理相同的零点，避免把起始偏移和 Opus 尾音当成丢失的视频帧。
    const webm = format?.format_name?.split(',').includes('webm');
    const offset = webm ? start : 0;
    const durationTicks = positiveTicks(Number(format?.duration) - offset);
    const taggedEnd =
      webm && video?.tags?.DURATION ? parseHmsTimestampSeconds(video.tags.DURATION) : undefined;
    return {
      kind,
      durationTicks,
      videoEndTick:
        positiveTicks(lead + Number(video?.duration)) ??
        (taggedEnd !== undefined ? positiveTicks(taggedEnd - start) : undefined) ??
        (webm && start > 0 ? durationTicks : undefined),
    };
  } catch {
    signal?.throwIfAborted();
    /* 本机没有合规探测器或容器不支持时仍可登记。 */
  }
  return undefined;
}

async function fileDigestWithIdentity(
  path: string,
  signal?: AbortSignal,
): Promise<{ digest: string; identity?: FileIdentity }> {
  const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const statBefore = await file.stat({ bigint: true });
    if (!statBefore.isFile()) throw new Error('只能导入普通文件');
    const digest = await hashFileHandle(file, signal);
    const statAfter = await file.stat({ bigint: true });
    const before: FileIdentity = {
      dev: statBefore.dev,
      ino: statBefore.ino,
      size: statBefore.size,
      mtimeNs: statBefore.mtimeNs,
      ctimeNs: statBefore.ctimeNs,
    };
    const after: FileIdentity = {
      dev: statAfter.dev,
      ino: statAfter.ino,
      size: statAfter.size,
      mtimeNs: statAfter.mtimeNs,
      ctimeNs: statAfter.ctimeNs,
    };
    return sameFileIdentity(before, after) ? { digest, identity: before } : { digest };
  } finally {
    await file.close();
  }
}

/** 对已由调用方定位的普通媒体流式计算 SHA-256，避免整段视频驻留内存。 */
export async function fileDigest(path: string, signal?: AbortSignal) {
  return (await fileDigestWithIdentity(path, signal)).digest;
}

async function hasOriginal(
  directory: string,
  asset: AssetRecord,
  selected: string,
  signal?: AbortSignal,
) {
  try {
    const path = registeredMediaPath(directory, asset);
    return path === selected || (await fileDigest(path, signal)) === asset.sha256;
  } catch {
    signal?.throwIfAborted();
    return false;
  }
}

/** 内容指纹流式计算；可选落轨与首次登记作为同一组创作者命令提交，并在指纹稳定时附带物理身份供上层预热缓存。 */
export async function ingestAsset(
  directory: string,
  work: WorkDocument,
  filePath: string,
  request: Extract<DesktopRequest, { type: 'import_asset' }>,
  signal?: AbortSignal,
) {
  const file = realpathSync.native(filePath);
  const mime = requireMediaMime(file);
  const { digest: sha256, identity: fileIdentity } = await fileDigestWithIdentity(file, signal);
  const existing = work.assets.find((asset) => asset.sha256 === sha256);
  const topKind = mime.split('/')[0];
  const extensionKind: AssetRecord['kind'] | undefined =
    topKind === 'image' || topKind === 'audio' || topKind === 'video'
      ? topKind
      : topKind === 'model'
        ? 'model_3d'
        : undefined;
  if (!extensionKind) throw new Error('不支持此媒体类型');
  const probed =
    (extensionKind === 'video' || extensionKind === 'audio') && !existing?.durationTicks
      ? await probeMedia(file, signal)
      : undefined;
  // 同指纹重新关联沿用原有登记，改扩展名不能改变旧引用或清除录音来源。
  const mediaKind = existing?.kind ?? probed?.kind ?? extensionKind;
  const durationTicks = existing?.durationTicks ?? probed?.durationTicks;
  const commands: WorkCommand[] = [];
  let asset = existing;
  let pointsToImportedFile: boolean;
  // 正常重复导入保持原登记。若原件已丢失或换成其他内容，用户选中的同指纹文件可恢复所有旧引用。
  if (!asset || !(await hasOriginal(directory, asset, file, signal))) {
    // 导入文件与作品目录两侧均须先经 realpathSync.native 规范化再求相对路径；
    // 若作品目录路径经过符号链接（如 macOS 下 /var -> /private/var）而未规范化，
    // relative 会得到跨根的 ../ 路径，导致作品内 assets/ 下的素材被误判为外部素材。
    const workRoot = realpathSync.native(directory);
    const rel = relative(workRoot, file).split(sep).join('/');
    const audioSource = existing && privateAudioSource(existing);
    asset = {
      ...existing,
      ...(audioSource && { audioSource }),
      id: existing?.id ?? randomUUID(),
      kind: mediaKind,
      sha256,
      licenseStatus: existing?.licenseStatus ?? 'unconfirmed',
      location: rel.startsWith('assets/')
        ? { kind: 'archived', path: WorkAssetPathSchema.parse(rel) }
        : { kind: 'external', path: file },
      ...(durationTicks !== undefined && { durationTicks }),
    };
    commands.push({ type: existing ? 'update_asset' : 'register_asset', asset });
    pointsToImportedFile = true;
  } else {
    try {
      pointsToImportedFile = realpathSync.native(registeredMediaPath(directory, asset)) === file;
    } catch {
      pointsToImportedFile = false;
    }
  }
  const verifiedIdentity = pointsToImportedFile ? fileIdentity : undefined;
  const baseResult = verifiedIdentity ? { asset, commands, verifiedIdentity } : { asset, commands };
  if (request.insertAtTick === undefined) return baseResult;
  const trackKind = mediaTrackKind(mediaKind);
  if (!trackKind) return baseResult;
  const track = work.tracks.find((t) =>
    request.trackId ? t.id === request.trackId : t.kind === trackKind,
  );
  if (!track) throw new Error('找不到目标轨道');
  const clip = createMediaClip({
    asset: { ...asset, durationTicks },
    title: basename(file),
    startTick: request.insertAtTick,
    id: randomUUID(),
    takeId: randomUUID(),
  });
  commands.push({ type: 'add_clip', trackId: track.id, clip });
  return baseResult;
}

/** 插件字节用内容指纹归档。登记沿用本地导入规则，文件名不由插件控制。 */
export async function ingestGeneratedMedia(
  directory: string,
  work: WorkDocument,
  media: PluginMedia,
  origin?: Pick<AssetRecord, 'licenseStatus' | 'durationTicks' | 'audioSource'>,
  signal?: AbortSignal,
) {
  const ext = extname(media.filename).toLowerCase();
  if (!media.bytes.length || requireMediaMime(media.filename).split('/')[0] !== media.kind)
    throw new Error('生成素材为空或类型不受支持');
  const digest = createHash('sha256').update(media.bytes).digest('hex');
  const file = workPath(directory, 'assets/generated/' + digest + ext);
  let created = false;
  const discard = () => {
    if (created) unlinkSync(workPath(directory, 'assets/generated/' + digest + ext));
  };
  try {
    if (existsSync(file)) {
      if ((await fileDigest(file, signal)) !== digest)
        throw new Error('生成素材归档的内容指纹不符');
    } else {
      mkdirSync(dirname(file), { recursive: true });
      createFileAtomic(file, media.bytes);
      created = true;
    }
    const { asset, commands } = await ingestAsset(
      directory,
      work,
      file,
      { type: 'import_asset' },
      signal,
    );
    if (asset.kind !== media.kind) throw new Error('生成素材指纹与已登记类型冲突');
    const entry = commands[0];
    if (entry?.type === 'register_asset' && origin) {
      entry.asset.licenseStatus = origin.licenseStatus;
      if (origin.audioSource) entry.asset.audioSource = origin.audioSource;
      if (origin.durationTicks !== undefined) entry.asset.durationTicks = origin.durationTicks;
    }
    // 同指纹已有可用登记时复用原件，清除本次创建的重复副本。
    if (!entry) discard();
    return { asset, commands, discard: entry ? discard : undefined };
  } catch (error) {
    discard();
    throw error;
  }
}

/** 流式哈希单块读取字节数（256 KiB），避免整段视频驻留内存。 */
const HASH_CHUNK_BYTES = 256 * 1024;

/** 基于 bigint fstat 的文件物理身份快照，用于核验文件句柄未被替换或原地改写。 */
export interface FileIdentity {
  readonly dev: bigint;
  readonly ino: bigint;
  readonly size: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
}

/** 比较两份 bigint 文件物理身份是否完全一致（dev、ino、size、mtimeNs、ctimeNs 五元组）。 */
export function sameFileIdentity(a: FileIdentity, b: FileIdentity): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}

/**
 * 在已打开的只读 FileHandle 上从偏移 0 分块流式计算 SHA-256。
 * 严禁调用 readFile 整读入内存；采用显式偏移读取，不改变句柄位置并支持 AbortSignal 中止。
 */
export async function hashFileHandle(handle: FileHandle, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const hash = createHash('sha256');
  const buffer = new Uint8Array(HASH_CHUNK_BYTES);
  let offset = 0;
  for (;;) {
    signal?.throwIfAborted();
    const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, offset);
    if (bytesRead <= 0) break;
    hash.update(bytesRead === buffer.byteLength ? buffer : buffer.subarray(0, bytesRead));
    offset += bytesRead;
  }
  signal?.throwIfAborted();
  return hash.digest('hex');
}

/**
 * 以只读句柄方式打开已登记素材，供自定义媒体协议按 Range 流式读取而无需整文件入内存。
 * 归档素材严格沿用 workPath + O_NOFOLLOW + 单硬链 + dev/ino 身份复核；调用方必须在结束或取消时关闭返回的 handle。
 */
export async function openRegisteredAssetForRead(directory: string, asset: AssetRecord) {
  const archived = asset.location.kind === 'archived';
  const file = archived
    ? workPath(directory, asset.location.path)
    : registeredMediaPath(directory, asset);
  const expected = archived ? lstatSync(file, { bigint: true, throwIfNoEntry: false }) : undefined;
  if (archived && !expected) throw new Error('素材文件不存在');
  if (expected && (!expected.isFile() || expected.nlink !== 1n))
    throw new Error('归档素材必须是独立普通文件');
  const mimeType = requireMediaMime(file);
  const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);
  const handle = await open(file, archived ? flags | (constants.O_NOFOLLOW ?? 0) : flags);
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile()) throw new Error('素材必须是普通文件');
    if (expected && (stat.nlink !== 1n || stat.dev !== expected.dev || stat.ino !== expected.ino))
      throw new Error('读取期间归档素材已变化');
    const sizeBytes = Number(stat.size);
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0)
      throw new Error('素材文件大小超出安全范围');
    const identity: FileIdentity = {
      dev: stat.dev,
      ino: stat.ino,
      size: stat.size,
      mtimeNs: stat.mtimeNs,
      ctimeNs: stat.ctimeNs,
    };
    return { handle, mimeType, sizeBytes, identity };
  } catch (error) {
    await handle.close();
    throw error;
  }
}
