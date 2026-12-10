import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import {
  AssetRecordSchema,
  TICKS_PER_SECOND,
  VideoProxyIndexSchema,
  type AssetRecord,
  type VideoProxyIndex,
} from '@linetest/contracts';
import { workPath } from './acp-policy.js';
import { hashFileHandle, sameFileIdentity, type FileIdentity } from './asset-ingest.js';
import { writeFileAtomic } from './atomic-fs.js';
import { findVerifiedFfmpeg, type VerifiedFfmpeg } from './ffmpeg-bin.js';

const CACHE_DIR = '.linetest/proxies';
const PROXY_ENCODERS = [
  { name: 'h264_videotoolbox', args: ['-b:v', '2M', '-allow_sw', '1'] },
  { name: 'h264_mf', args: ['-b:v', '2M'] },
  { name: 'libopenh264', args: ['-b:v', '2M'] },
  {
    name: 'libvpx-vp9',
    args: ['-crf', '34', '-b:v', '0', '-cpu-used', '4', '-lag-in-frames', '0'],
  },
];
/** 数组下标是代理帧号，值是原件显示时间的整数刻度。代理文件以首个视频帧的刻度为零点，并固化原件尺寸。 */
export type ProxyIndex = VideoProxyIndex;
/** 就绪时同时取得代理视频与帧映射；不可用或失败时带可读原因。 */
export type VideoProxyResult =
  | { status: 'ready'; proxyPath: string; indexPath: string; index: ProxyIndex; reused: boolean }
  | { status: 'unavailable' | 'failed'; reason: string };

const pendingByPath = new Map<string, Promise<VideoProxyResult>>();
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const run = promisify(execFile);

function readCachedIndex(indexPath: string, proxyPath: string) {
  const proxy = lstatSync(proxyPath, { throwIfNoEntry: false });
  const sidecar = lstatSync(indexPath, { throwIfNoEntry: false });
  if (!proxy?.isFile() || !sidecar?.isFile() || proxy.nlink !== 1 || sidecar.nlink !== 1) return;
  try {
    const json: unknown = JSON.parse(readFileSync(indexPath, 'utf8'));
    const parsed = VideoProxyIndexSchema.safeParse(json);
    if (parsed.success && parsed.data.proxySizeBytes === proxy.size) return parsed.data;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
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

/** 校验并返回当前作品 `.linetest/proxies/` 下已就绪的 v2 代理路径与索引；旧版或越界均返回 undefined。 */
export function readReadyVideoProxy(
  directory: string,
  record: AssetRecord,
): { proxyPath: string; indexPath: string; index: ProxyIndex } | undefined {
  const asset = AssetRecordSchema.parse(record);
  if (asset.kind !== 'video') return undefined;
  const stem = `${CACHE_DIR}/${asset.sha256.slice(0, 16)}`;
  const proxyPath = workPath(directory, `${stem}.720p.mp4`);
  const indexPath = workPath(directory, `${stem}.index.json`);
  const cached = readCachedIndex(indexPath, proxyPath);
  if (!cached || cached.sourceSha256 !== asset.sha256) return undefined;
  return { proxyPath, indexPath, index: cached };
}

async function findProxyEncoder(ffmpeg: VerifiedFfmpeg, signal?: AbortSignal) {
  const { stdout } = await run(ffmpeg.command, ['-hide_banner', '-encoders'], {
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

function encodeProxy(
  ffmpeg: VerifiedFfmpeg,
  encoder: (typeof PROXY_ENCODERS)[number],
  source: string,
  temp: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const timeBase = `1/${TICKS_PER_SECOND}`;
  const scale =
    "scale=w='max(2,min(iw,1280))':h='max(2,min(ih,720))':force_original_aspect_ratio=decrease:force_divisible_by=2";
  const child = spawn(
    ffmpeg.command,
    [
      '-hide_banner',
      '-nostdin',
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
    ],
    { env: ffmpeg.env, signal, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  return new Promise<{
    sourceFrameTicks: number[];
    sourceWidthPx: number;
    sourceHeightPx: number;
  }>((resolve, reject) => {
    const sourceFrameTicks: number[] = [];
    let sourceWidthPx: number | undefined;
    let sourceHeightPx: number | undefined;
    let encodedFrames = 0;
    let diagnostics = '';
    let spawnError: Error | undefined;
    const progress = createInterface({ input: child.stdout });
    const stderr = createInterface({ input: child.stderr });
    progress.on('line', (line) => {
      const match = /^frame=(\d+)$/.exec(line);
      if (match) encodedFrames = Number(match[1]);
    });
    stderr.on('line', (line) => {
      const frame = /\[Parsed_showinfo_\d+ @ [^\]]+\]\s+n:\s*(\d+)\s+pts:\s*(-?\d+)\s/.exec(line);
      if (frame && Number(frame[1]) === sourceFrameTicks.length) {
        sourceFrameTicks.push(Number(frame[2]));
        if (sourceWidthPx === undefined || sourceHeightPx === undefined) {
          const parsedSize = parseShowinfoDisplaySize(line);
          if (parsedSize) {
            sourceWidthPx = parsedSize.sourceWidthPx;
            sourceHeightPx = parsedSize.sourceHeightPx;
          }
        }
      }
      diagnostics = (diagnostics + line + '\n').slice(-4096);
    });
    child.once('error', (error) => {
      spawnError = error;
    });
    // 等待进程及管道关闭后才允许清理临时视频。取消由 spawn 按信号终止进程。
    child.once('close', (code) => {
      progress.close();
      stderr.close();
      if (signal?.aborted) reject(signal.reason);
      else if (spawnError) reject(spawnError);
      else if (code !== 0)
        reject(new Error('FFmpeg 生成代理失败：' + (diagnostics.trim() || code)));
      else if (!encodedFrames || encodedFrames !== sourceFrameTicks.length)
        reject(new Error('FFmpeg 的代理帧数与源帧索引不一致'));
      else if (sourceWidthPx === undefined || sourceHeightPx === undefined)
        reject(new Error('FFmpeg 未输出原件视频分辨率'));
      else resolve({ sourceFrameTicks, sourceWidthPx, sourceHeightPx });
    });
  });
}

/** 代理生成前向宿主委托源文件指纹核验的结果，便于与协议侧复用已核验缓存及在途哈希表。 */
export type SourceIdentityVerificationResult = 'verified' | 'mismatch' | 'changed';

/**
 * 为已登记视频生成 720p 短 GOP 代理。同一作品和文件名前缀的请求串行，允许独立取消或重试。
 * 若本次执行对原件完成了流式 SHA-256 核验，可通过可选回调回传原件物理身份五元组供上层缓存复用；
 * 调用方也可传入 verifySourceIdentity 与媒体协议共享在途去重表及已核验缓存，避免同一文件并发重复读取。
 */
export async function ensureVideoProxy(
  directory: string,
  record: AssetRecord,
  ffmpegPath?: string,
  signal?: AbortSignal,
  onSourceVerified?: (identity: FileIdentity) => void,
  verifySourceIdentity?: (
    identity: FileIdentity,
    signal?: AbortSignal,
  ) => Promise<SourceIdentityVerificationResult>,
): Promise<VideoProxyResult> {
  try {
    signal?.throwIfAborted();
    const asset = AssetRecordSchema.parse(record);
    if (asset.kind !== 'video') throw new Error('预览代理仅适用于视频素材');
    const source =
      asset.location.kind === 'archived'
        ? workPath(directory, asset.location.path)
        : asset.location.path;
    if (!isAbsolute(source)) throw new Error('视频素材必须使用本机绝对路径');
    const stem = `${CACHE_DIR}/${asset.sha256.slice(0, 16)}`;
    const proxyPath = workPath(directory, `${stem}.720p.mp4`);
    const indexPath = workPath(directory, `${stem}.index.json`);
    const previous = pendingByPath.get(proxyPath);
    const build = async (): Promise<VideoProxyResult> => {
      signal?.throwIfAborted();
      workPath(directory, `${stem}.720p.mp4`);
      workPath(directory, `${stem}.index.json`);
      const cached = readCachedIndex(indexPath, proxyPath);
      if (cached) {
        if (cached.sourceSha256 !== asset.sha256) throw new Error('视频代理缓存的短指纹冲突');
        return { status: 'ready', proxyPath, indexPath, index: cached, reused: true };
      }
      let ffmpeg: VerifiedFfmpeg | undefined;
      try {
        ffmpeg = await findVerifiedFfmpeg(ffmpegPath, signal);
      } catch (error) {
        signal?.throwIfAborted();
        return { status: 'unavailable', reason: message(error) };
      }
      if (!ffmpeg) return { status: 'unavailable', reason: '未找到合规的 LGPL FFmpeg' };
      const encoder = await findProxyEncoder(ffmpeg, signal);
      if (!encoder)
        return {
          status: 'unavailable',
          reason: '合规的 FFmpeg 未提供预览可用的 AVC 或 VP9 编码器',
        };
      const archived = asset.location.kind === 'archived';
      if (archived) workPath(directory, asset.location.path);
      const expectedBefore = archived
        ? lstatSync(source, { bigint: true, throwIfNoEntry: false })
        : undefined;
      if (archived && (!expectedBefore || !expectedBefore.isFile() || expectedBefore.nlink !== 1n))
        throw new Error('视频素材必须是普通文件，归档素材须是独立文件');
      const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);
      const sourceHandle = await open(
        source,
        archived ? flags | (constants.O_NOFOLLOW ?? 0) : flags,
      );
      let sourceHandleClosed = false;
      const closeSourceHandle = async () => {
        if (sourceHandleClosed) return;
        sourceHandleClosed = true;
        await sourceHandle.close().catch(() => {});
      };
      let sourceBefore: FileIdentity;
      try {
        const statBefore = await sourceHandle.stat({ bigint: true });
        if (
          !statBefore.isFile() ||
          (archived &&
            (statBefore.nlink !== 1n ||
              statBefore.dev !== expectedBefore?.dev ||
              statBefore.ino !== expectedBefore?.ino))
        )
          throw new Error('视频素材必须是普通文件，归档素材须是独立文件');
        sourceBefore = {
          dev: statBefore.dev,
          ino: statBefore.ino,
          size: statBefore.size,
          mtimeNs: statBefore.mtimeNs,
          ctimeNs: statBefore.ctimeNs,
        };
        if (verifySourceIdentity) {
          // 委托宿主共享在途表/已核验缓存完成核验前先释放临时探测句柄，避免多占文件描述符。
          await closeSourceHandle();
          const verification = await verifySourceIdentity(sourceBefore, signal);
          if (verification === 'mismatch') throw new Error('视频素材内容与登记指纹不符');
          if (verification === 'changed') throw new Error('视频素材在生成代理期间发生变化');
          onSourceVerified?.(sourceBefore);
        } else {
          const digest = await hashFileHandle(sourceHandle, signal);
          if (digest !== asset.sha256) throw new Error('视频素材内容与登记指纹不符');
          const statAfterHash = await sourceHandle.stat({ bigint: true });
          const identityAfterHash: FileIdentity = {
            dev: statAfterHash.dev,
            ino: statAfterHash.ino,
            size: statAfterHash.size,
            mtimeNs: statAfterHash.mtimeNs,
            ctimeNs: statAfterHash.ctimeNs,
          };
          if (!sameFileIdentity(sourceBefore, identityAfterHash))
            throw new Error('视频素材在生成代理期间发生变化');
          onSourceVerified?.(sourceBefore);
        }
      } finally {
        await closeSourceHandle();
      }
      signal?.throwIfAborted();
      if (archived) workPath(directory, asset.location.path);
      mkdirSync(workPath(directory, CACHE_DIR), { recursive: true, mode: 0o700 });
      const temp = workPath(directory, `${stem}.${randomUUID()}.tmp.mp4`);
      closeSync(openSync(temp, 'wx', 0o600));
      let publishedVideo = false;
      try {
        const { sourceFrameTicks, sourceWidthPx, sourceHeightPx } = await encodeProxy(
          ffmpeg,
          encoder,
          source,
          temp,
          signal,
        );
        const sourceAfter = statSync(source, { bigint: true });
        if (
          !sameFileIdentity(sourceBefore, {
            dev: sourceAfter.dev,
            ino: sourceAfter.ino,
            size: sourceAfter.size,
            mtimeNs: sourceAfter.mtimeNs,
            ctimeNs: sourceAfter.ctimeNs,
          })
        )
          throw new Error('视频素材在生成代理期间发生变化');
        const index = VideoProxyIndexSchema.parse({
          version: 2,
          sourceSha256: asset.sha256,
          proxySizeBytes: statSync(temp).size,
          sourceWidthPx,
          sourceHeightPx,
          ticksPerSecond: TICKS_PER_SECOND,
          sourceFrameTicks,
        });
        const fd = openSync(temp, 'r+');
        try {
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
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
        return { status: 'ready', proxyPath, indexPath, index, reused: false };
      } catch (error) {
        if (publishedVideo) rmSync(proxyPath, { force: true });
        throw error;
      } finally {
        rmSync(temp, { force: true });
      }
    };
    const result = (async () => {
      await previous;
      try {
        return await build();
      } catch (error) {
        return { status: 'failed', reason: message(error) } as const;
      }
    })();
    pendingByPath.set(proxyPath, result);
    try {
      return await result;
    } finally {
      if (pendingByPath.get(proxyPath) === result) pendingByPath.delete(proxyPath);
    }
  } catch (error) {
    return { status: 'failed', reason: message(error) };
  }
}
