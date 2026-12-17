import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, renameSync, rmSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import {
  TICKS_PER_SECOND,
  VideoProxyIndexSchema,
  type AssetRecord,
  type VideoProxyIndex,
} from '@linetest/contracts';
import { workPath } from '../../../infra/acp-policy.js';
import { writeFileAtomic } from '../../../infra/atomic-fs.js';
import { findVerifiedFfmpeg, type VerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';
import {
  hashFileHandle,
  probeMedia,
  sameFileIdentity,
  toFileIdentity,
  type FileIdentity,
} from './media-probe.js';

const run = promisify(execFile);

export const PROXY_ENCODERS = [
  { name: 'h264_videotoolbox', args: ['-b:v', '2M', '-allow_sw', '1'] },
  { name: 'h264_mf', args: ['-b:v', '2M'] },
  { name: 'libopenh264', args: ['-b:v', '2M'] },
  {
    name: 'libvpx-vp9',
    args: ['-crf', '34', '-b:v', '0', '-cpu-used', '4', '-lag-in-frames', '0'],
  },
] as const;

export type ProxyEncoderSpec = (typeof PROXY_ENCODERS)[number];

export interface EncodedProxyFrames {
  readonly sourceFrameTicks: number[];
  readonly lastFrameDurationTicks?: number;
  readonly sourceWidthPx: number;
  readonly sourceHeightPx: number;
}

/**
 * 从 FFmpeg `showinfo` 输出行解析原件显示像素尺寸。
 * 同时解析存储尺寸 `s:WxH` 与像素宽高比 `sar:N/D`（兼容 `sar:N:D`）；
 * 当 `sar` 缺失、为 `0:1`/`0/1` 或 `1:1`/`1/1` 时按 1 处理，否则显示宽度为 `round(存储宽 × sar)`、高度不变。
 */
export function parseShowinfoDisplaySize(
  line: string,
): { sourceWidthPx: number; sourceHeightPx: number } | undefined {
  const size = /\bs:(\d+)x(\d+)\b/.exec(line);
  if (!size) return undefined;
  const storedWidthPx = Number(size[1]);
  const storedHeightPx = Number(size[2]);
  if (
    !Number.isSafeInteger(storedWidthPx) ||
    storedWidthPx <= 0 ||
    !Number.isSafeInteger(storedHeightPx) ||
    storedHeightPx <= 0
  ) {
    return undefined;
  }
  const sar = /\bsar:(\d+)[/:](\d+)\b/.exec(line);
  if (!sar) {
    return { sourceWidthPx: storedWidthPx, sourceHeightPx: storedHeightPx };
  }
  const sarNum = Number(sar[1]);
  const sarDen = Number(sar[2]);
  if (
    !Number.isSafeInteger(sarNum) ||
    !Number.isSafeInteger(sarDen) ||
    sarNum <= 0 ||
    sarDen <= 0 ||
    sarNum === sarDen
  ) {
    return { sourceWidthPx: storedWidthPx, sourceHeightPx: storedHeightPx };
  }
  const displayWidthPx = Math.round((storedWidthPx * sarNum) / sarDen);
  if (!Number.isSafeInteger(displayWidthPx) || displayWidthPx <= 0) return undefined;
  return { sourceWidthPx: displayWidthPx, sourceHeightPx: storedHeightPx };
}

export async function findProxyEncoder(
  ffmpeg: VerifiedFfmpeg,
  signal?: AbortSignal,
): Promise<ProxyEncoderSpec | undefined> {
  const { stdout } = await run(ffmpeg.command, ['-hide_banner', '-encoders'], {
    windowsHide: true,
    env: ffmpeg.env,
    signal,
    timeout: 10_000,
    killSignal: 'SIGKILL',
  });
  // 预览必须能用 Chromium 解码，可用的 AVC 编码器优先，其次 VP9。
  const encoders = new Set(
    [...stdout.matchAll(/^\s*V[A-Z.]{5}\s+(\S+)/gm)].map((entry) => entry[1]),
  );
  return PROXY_ENCODERS.find((encoder) => encoders.has(encoder.name));
}

/** 按源时间轴的末帧终点判断覆盖，不扣掉首帧前的空白。用近期帧间隔的中位数容忍两帧误差，
 * 避免 VFR 的单次长停顿掩盖真正的截断。旧索引没有末帧时长时按一帧估算。 */
export function coversVideo(
  index: Pick<
    VideoProxyIndex,
    'sourceFrameTicks' | 'sourceVideoEndTick' | 'lastFrameDurationTicks'
  >,
  durationTicks?: number,
): boolean {
  const end = index.sourceVideoEndTick ?? durationTicks;
  if (!end) return true;
  const ticks = index.sourceFrameTicks.slice(-61);
  const gaps = ticks
    .slice(1)
    .map((tick, i) => tick - (ticks[i] ?? 0))
    .sort((a, b) => a - b);
  const step = gaps[Math.floor(gaps.length / 2)] ?? TICKS_PER_SECOND / 30;
  const last = ticks.at(-1) ?? 0;
  return last + (index.lastFrameDurationTicks ?? step) + 2 * step >= end;
}

interface EncodeProxyState {
  readonly sourceFrameTicks: number[];
  sourceWidthPx: number | undefined;
  sourceHeightPx: number | undefined;
  encodedFrames: number;
  lastFrameDurationTicks: number | undefined;
  decodeError: boolean;
  spawnError: Error | undefined;
}

function buildEncodeProxyArgs(encoder: ProxyEncoderSpec, source: string, temp: string): string[] {
  const timeBase = `1/${TICKS_PER_SECOND}`;
  const scale =
    "scale=w='max(2,min(iw,1280))':h='max(2,min(ih,720))':force_original_aspect_ratio=decrease:force_divisible_by=2";
  return [
    '-hide_banner',
    '-nostdin',
    '-xerror',
    '-y',
    '-loglevel',
    'info',
    '-nostats',
    '-progress',
    'pipe:1',
    '-protocol_whitelist',
    'file',
    '-format_whitelist',
    'mov,matroska,webm',
    '-i',
    source,
    '-map',
    '0:V:0',
    '-an',
    // 保留 VFR 显示顺序及刻度。showinfo 位于缩放与归零前以记录原件分辨率与源刻度，代理用同一时间基且禁用补帧、丢帧及 B 帧。
    '-vf',
    `settb=${timeBase},showinfo=checksum=0,${scale},settb=${timeBase},setpts=PTS-STARTPTS`,
    '-fps_mode',
    'passthrough',
    '-enc_time_base',
    timeBase,
    '-video_track_timescale',
    String(TICKS_PER_SECOND),
    '-c:v',
    encoder.name,
    ...encoder.args,
    '-pix_fmt',
    'yuv420p',
    '-g',
    '15',
    '-keyint_min',
    '15',
    '-bf',
    '0',
    '-movflags',
    '+faststart',
    temp,
  ];
}

function feedProxyStderrLine(line: string, state: EncodeProxyState): void {
  const frame = /\[Parsed_showinfo_\d+ @ [^\]]+\]\s+n:\s*(\d+)\s+pts:\s*(-?\d+)\s/.exec(line);
  if (frame && Number(frame[1]) === state.sourceFrameTicks.length) {
    state.sourceFrameTicks.push(Number(frame[2]));
    state.lastFrameDurationTicks = Number(/\bduration:\s*(\d+)/.exec(line)?.[1]);
    if (state.sourceWidthPx === undefined || state.sourceHeightPx === undefined) {
      const parsedSize = parseShowinfoDisplaySize(line);
      if (parsedSize) {
        state.sourceWidthPx = parsedSize.sourceWidthPx;
        state.sourceHeightPx = parsedSize.sourceHeightPx;
      }
    }
  }
  const hasDecodeError =
    /^\[[^\]]+ @ [^\]]+\]/.test(line) &&
    /error (?:while |during )?decoding|corrupt (?:input )?packet|partial file|invalid data found|packet corrupt|error submitting packet/i.test(
      line,
    );
  if (hasDecodeError) state.decodeError = true;
}

function finalizeEncodedProxy(
  code: number | null,
  state: EncodeProxyState,
  signal?: AbortSignal,
): EncodedProxyFrames {
  if (signal?.aborted) throw signal.reason;
  if (state.spawnError) throw state.spawnError;
  if (state.decodeError) throw new Error('视频解码失败，原件可能已截断或损坏');
  if (code !== 0) throw new Error('FFmpeg 视频解码或代理编码失败');
  if (!state.encodedFrames || state.encodedFrames !== state.sourceFrameTicks.length) {
    throw new Error('FFmpeg 的代理帧数与源帧索引不一致');
  }
  if (state.sourceWidthPx === undefined || state.sourceHeightPx === undefined) {
    throw new Error('FFmpeg 未输出原件视频分辨率');
  }
  return {
    sourceFrameTicks: state.sourceFrameTicks,
    sourceWidthPx: state.sourceWidthPx,
    sourceHeightPx: state.sourceHeightPx,
    ...(state.lastFrameDurationTicks && { lastFrameDurationTicks: state.lastFrameDurationTicks }),
  };
}

export function encodeProxy(input: {
  ffmpeg: VerifiedFfmpeg;
  encoder: ProxyEncoderSpec;
  source: string;
  temp: string;
  signal?: AbortSignal | undefined;
}): Promise<EncodedProxyFrames> {
  const { ffmpeg, encoder, source, temp, signal } = input;
  signal?.throwIfAborted();
  const child = spawn(ffmpeg.command, buildEncodeProxyArgs(encoder, source, temp), {
    windowsHide: true,
    env: ffmpeg.env,
    signal,
    killSignal: 'SIGKILL',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise<EncodedProxyFrames>((resolve, reject) => {
    const state: EncodeProxyState = {
      sourceFrameTicks: [],
      sourceWidthPx: undefined,
      sourceHeightPx: undefined,
      encodedFrames: 0,
      lastFrameDurationTicks: undefined,
      decodeError: false,
      spawnError: undefined,
    };
    const progress = createInterface({ input: child.stdout });
    const stderr = createInterface({ input: child.stderr });
    progress.on('line', (line) => {
      const match = /^frame=(\d+)$/.exec(line);
      if (match) state.encodedFrames = Number(match[1]);
    });
    stderr.on('line', (line) => feedProxyStderrLine(line, state));
    child.once('error', (error) => {
      state.spawnError = error;
    });
    // 等待进程及管道关闭后才允许清理临时视频。取消由 spawn 按信号终止进程。
    child.once('close', (code) => {
      progress.close();
      stderr.close();
      try {
        resolve(finalizeEncodedProxy(code, state, signal));
      } catch (error) {
        reject(error);
      }
    });
  });
}

export async function resolveProxyToolchain(
  ffmpegPath: string | undefined,
  signal: AbortSignal | undefined,
): Promise<
  { ok: true; ffmpeg: VerifiedFfmpeg; encoder: ProxyEncoderSpec } | { ok: false; reason: string }
> {
  let ffmpeg: VerifiedFfmpeg | undefined;
  try {
    ffmpeg = await findVerifiedFfmpeg(ffmpegPath, signal);
  } catch (error) {
    signal?.throwIfAborted();
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  if (!ffmpeg) return { ok: false, reason: '未找到合规的 LGPL FFmpeg' };
  const encoder = await findProxyEncoder(ffmpeg, signal);
  if (!encoder) return { ok: false, reason: '合规的 FFmpeg 未提供预览可用的 AVC 或 VP9 编码器' };
  return { ok: true, ffmpeg, encoder };
}

async function hashAndSyncTempProxy(
  temp: string,
  signal?: AbortSignal,
): Promise<{ proxySizeBytes: number; proxySha256: string }> {
  // 对刚编码完成的临时代理视频计算内容 SHA-256 并落盘 fsync，随索引一并原子发布。
  const tempHandle = await open(temp, 'r+');
  try {
    const proxySizeBytes = Number((await tempHandle.stat({ bigint: true })).size);
    const proxySha256 = await hashFileHandle(tempHandle, signal);
    await tempHandle.sync();
    return { proxySizeBytes, proxySha256 };
  } finally {
    await tempHandle.close();
  }
}

interface PublishProxyInput {
  directory: string;
  cacheDir: string;
  asset: AssetRecord;
  source: string;
  stem: string;
  proxyPath: string;
  indexPath: string;
  ffmpeg: VerifiedFfmpeg;
  encoder: ProxyEncoderSpec;
  sourceBefore: FileIdentity;
  signal?: AbortSignal | undefined;
}

export async function encodeAndPublishProxy(input: PublishProxyInput) {
  const { directory, cacheDir, asset, source, stem, proxyPath, indexPath } = input;
  const { ffmpeg, encoder, sourceBefore, signal } = input;
  if (asset.location.kind === 'archived') workPath(directory, asset.location.path);
  mkdirSync(workPath(directory, cacheDir), { recursive: true, mode: 0o700 });
  const temp = workPath(directory, `${stem}.${randomUUID()}.tmp.mp4`);
  closeSync(openSync(temp, 'wx', 0o600));
  let publishedVideo = false;
  try {
    const frames = await encodeProxy({ ffmpeg, encoder, source, temp, signal });
    // 旧作品可能只记录了容器时长，音频比视频更长时按真实视频流复核。
    const needsProbe = !asset.durationTicks || !coversVideo(frames, asset.durationTicks);
    const probed = needsProbe ? await probeMedia(source, signal, ffmpeg) : undefined;
    const sourceVideoEndTick = probed?.videoEndTick ?? asset.durationTicks ?? probed?.durationTicks;
    if (!coversVideo(frames, sourceVideoEndTick)) {
      throw new Error('代理画面时长不足，原件可能已截断或损坏');
    }
    const sourceAfter = toFileIdentity(statSync(source, { bigint: true }));
    if (!sameFileIdentity(sourceBefore, sourceAfter)) {
      throw new Error('视频素材在生成代理期间发生变化');
    }
    const { proxySizeBytes, proxySha256 } = await hashAndSyncTempProxy(temp, signal);
    const index = VideoProxyIndexSchema.parse({
      version: 2,
      sourceSha256: asset.sha256,
      proxySha256,
      proxySizeBytes,
      ...frames,
      ...(sourceVideoEndTick !== asset.durationTicks && { sourceVideoEndTick }),
      ticksPerSecond: TICKS_PER_SECOND,
    });
    signal?.throwIfAborted();
    workPath(directory, `${stem}.720p.mp4`);
    workPath(directory, `${stem}.index.json`);
    // 先移除旧的就绪标记，再发布视频，最后原子发布已刷新到磁盘的索引。
    writeFileAtomic(indexPath, JSON.stringify(index), {
      beforeRename: () => {
        rmSync(indexPath, { force: true });
        renameSync(temp, proxyPath);
        publishedVideo = true;
      },
    });
    return { status: 'ready' as const, proxyPath, indexPath, index, reused: false as const };
  } catch (error) {
    if (publishedVideo) rmSync(proxyPath, { force: true });
    throw error;
  } finally {
    rmSync(temp, { force: true });
  }
}
