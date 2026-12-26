import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { extname } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { RationalFpsSchema, TICKS_PER_SECOND } from '@linetest/contracts';
import { AppConfigStore } from '../../../infra/config/config-store.js';
import { findVerifiedFfprobe, type VerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';
import { wavFileDuration } from '../../../infra/media/wav.js';
import { parseHmsTimestampSeconds } from '../engine/ffmpeg-runner.js';

const run = promisify(execFile);

/** 流式哈希单块读取字节数（256 KiB），避免整段视频驻留内存。 */
const HASH_CHUNK_BYTES = 256 * 1024;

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
  flac: 'audio/flac',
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

export function requireMediaMime(path: string) {
  const mime = mediaMime(path);
  if (!mime) throw new Error('不支持此素材格式：' + extname(path));
  return mime;
}

/** 基于 bigint fstat 的文件物理身份快照，用于核验文件句柄未被替换或原地改写。 */
export interface FileIdentity {
  readonly dev: bigint;
  readonly ino: bigint;
  readonly size: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
}

/** 从 bigint fs.Stats 提取五元组物理身份。 */
export function toFileIdentity(stat: {
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
}): FileIdentity {
  return {
    dev: stat.dev,
    ino: stat.ino,
    size: stat.size,
    mtimeNs: stat.mtimeNs,
    ctimeNs: stat.ctimeNs,
  };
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

export async function fileDigestWithIdentity(
  path: string,
  signal?: AbortSignal,
): Promise<{ digest: string; identity?: FileIdentity }> {
  const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const statBefore = await file.stat({ bigint: true });
    if (!statBefore.isFile()) throw new Error('只能导入普通文件');
    const digest = await hashFileHandle(file, signal);
    const statAfter = await file.stat({ bigint: true });
    const before = toFileIdentity(statBefore);
    const after = toFileIdentity(statAfter);
    return sameFileIdentity(before, after) ? { digest, identity: before } : { digest };
  } finally {
    await file.close();
  }
}

/** 对已由调用方定位的普通媒体流式计算 SHA-256，避免整段视频驻留内存。 */
export async function fileDigest(path: string, signal?: AbortSignal) {
  return (await fileDigestWithIdentity(path, signal)).digest;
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
      avg_frame_rate: z.string().optional(),
      r_frame_rate: z.string().optional(),
      tags: z.object({ DURATION: z.string().optional() }).optional(),
      disposition: z.object({ attached_pic: z.number().optional() }).optional(),
    }),
  ),
});

function positiveTicks(seconds: number) {
  const ticks = Math.round(seconds * TICKS_PER_SECOND);
  return Number.isSafeInteger(ticks) && ticks > 0 ? ticks : undefined;
}

function readPreferredFfmpeg(ffmpeg?: VerifiedFfmpeg): VerifiedFfmpeg | string | undefined {
  if (ffmpeg) return ffmpeg;
  try {
    return new AppConfigStore().read().ffmpegPath;
  } catch {
    // 配置不可读时仍可探测随包版本。
    return undefined;
  }
}

function resolveVideoEndTick(input: {
  lead: number;
  start: number;
  webm: boolean;
  videoDuration: string | undefined;
  videoTagDuration: string | undefined;
  durationTicks: number | undefined;
}): number | undefined {
  const { lead, start, webm, videoDuration, videoTagDuration, durationTicks } = input;
  const fromStream = positiveTicks(lead + Number(videoDuration));
  if (fromStream !== undefined) return fromStream;
  const taggedEnd =
    webm && videoTagDuration ? parseHmsTimestampSeconds(videoTagDuration) : undefined;
  if (taggedEnd !== undefined) return positiveTicks(taggedEnd - start);
  return webm && start > 0 ? durationTicks : undefined;
}

function videoRate(video: z.infer<typeof probeInfo>['streams'][number] | undefined) {
  for (const value of [video?.avg_frame_rate, video?.r_frame_rate]) {
    if (!value) continue;
    const [numerator, denominator] = value.split('/').map(Number);
    const fps = RationalFpsSchema.safeParse({ numerator, denominator });
    if (fps.success) return fps.data;
  }
}

function parseProbedMetadata(stdout: string) {
  const { format, streams } = probeInfo.parse(JSON.parse(stdout));
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audio = streams.some((s) => s.codec_type === 'audio');
  const kind = video ? ('video' as const) : audio ? ('audio' as const) : undefined;
  // FFmpeg 默认以容器起点归零，首帧前的空白仍须计入源时间轴。
  const start = Number(format?.start_time ?? 0);
  const lead = Math.max(0, Number(video?.start_time ?? 0) - start);
  // WebM 的容器时长与轨道 DURATION 标签记录的是结束时间戳，流 duration 常缺失。
  // 换算到与代理相同的零点，避免把起始偏移和 Opus 尾音当成丢失的视频帧。
  const webm = Boolean(format?.format_name?.split(',').includes('webm'));
  const durationTicks = positiveTicks(Number(format?.duration) - (webm ? start : 0));
  const videoEndTick = resolveVideoEndTick({
    lead,
    start,
    webm,
    videoDuration: video?.duration,
    videoTagDuration: video?.tags?.DURATION,
    durationTicks,
  });
  return { kind, durationTicks, videoEndTick, fps: videoRate(video) };
}

/** 一次探测同时读取真实流类型、容器时长和视频终点。封面图片不算视频，音轨尾巴不算画面。 */
export async function probeMedia(path: string, signal?: AbortSignal, ffmpeg?: VerifiedFfmpeg) {
  if (extname(path).toLowerCase() === '.wav') {
    try {
      return {
        kind: 'audio' as const,
        durationTicks: wavFileDuration(path),
        videoEndTick: undefined,
        fps: undefined,
      };
    } catch {
      /* 压缩 WAV 继续交给合规的探测器。 */
    }
  }
  try {
    const probe = await findVerifiedFfprobe(readPreferredFfmpeg(ffmpeg), signal);
    if (!probe) return undefined;
    const { stdout } = await run(
      probe.command,
      [
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-show_entries',
        'format=format_name,duration,start_time:stream=codec_type,duration,start_time,avg_frame_rate,r_frame_rate:stream_disposition=attached_pic:stream_tags=DURATION',
        '-of',
        'json',
        path,
      ],
      { env: probe.env, timeout: 5000, killSignal: 'SIGKILL', signal, windowsHide: true },
    );
    return parseProbedMetadata(stdout);
  } catch {
    signal?.throwIfAborted();
    /* 本机没有合规探测器或容器不支持时仍可登记。 */
  }
  return undefined;
}
