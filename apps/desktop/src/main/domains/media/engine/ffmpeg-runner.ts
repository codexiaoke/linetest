import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';
import { MediaAnalysisError } from './types.js';

/** 只读本机素材；首个解码错误或空输出即失败，避免将局部结果当成整段分析。 */
export const ANALYSIS_INPUT_ARGS = [
  '-hide_banner',
  '-nostdin',
  '-nostats',
  '-loglevel',
  'info',
  '-xerror',
  '-abort_on',
  'empty_output',
  '-protocol_whitelist',
  'file',
] as const;

const HEAD_DIAGNOSTICS_LIMIT = 8192;
const TAIL_DIAGNOSTICS_LIMIT = 8192;

/** 单次 FFmpeg 进程执行完成后的原始退出与日志摘要。 */
export interface FfmpegRunResult {
  readonly exitCode: number | null;
  readonly exitSignal: NodeJS.Signals | null;
  /** stderr 开头日志片段（用于保留 `Input #0` 流与编码声明）。 */
  readonly stderrHead: string;
  /** stderr 尾部日志片段（用于定位退出时的解码或容器报错）。 */
  readonly stderrTail: string;
}

/** FFmpeg 子进程运行选项。 */
export interface RunFfmpegOptions {
  readonly signal?: AbortSignal;
  /** 逐行消费 stderr（已按换行切分），避免在长视频上整段缓存 stderr 撑爆内存。 */
  readonly onStderrLine?: (line: string) => void;
  /** 同步消费抽样帧的二进制流，不在主进程缓存整段视频。 */
  readonly onStdout?: (chunk: Buffer) => void;
}

/** 构造标准取消错误，优先沿用外部 `signal.reason`，缺省回退 `AbortError`。 */
export function createAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error && signal.reason.name === 'AbortError') {
    return signal.reason;
  }
  const message =
    typeof signal?.reason === 'string' && signal.reason.trim().length > 0
      ? signal.reason
      : '媒体分析任务已取消';
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

/** 校验 FFmpeg 可执行路径与源媒体文件路径前置条件。 */
export function validateFfmpegAndSource(ffmpegPath: string, sourcePath: string): void {
  if (ffmpegPath.trim().length === 0) {
    throw new MediaAnalysisError('INVALID_INPUT', 'FFmpeg 路径不能为空');
  }
  if (!isAbsolute(sourcePath)) {
    throw new MediaAnalysisError('INVALID_INPUT', '源媒体文件路径必须是本机绝对路径');
  }
  const stats = statSync(sourcePath, { throwIfNoEntry: false });
  if (!stats) {
    throw new MediaAnalysisError('INVALID_INPUT', `源媒体文件不存在：${sourcePath}`);
  }
  if (!stats.isFile()) {
    throw new MediaAnalysisError('INVALID_INPUT', `源媒体路径不是普通文件：${sourcePath}`);
  }
}

/**
 * 启动并托管单个 FFmpeg 只读分析子进程。
 *
 * 生命周期与回收约束：
 * - 调用方在进入前若 `signal` 已取消则直接抛出取消错误，不派生子进程；
 * - 运行中途触发 `signal` 时立即向子进程发送 `SIGKILL`，并等待 `close` 事件触发、
 *   `readline` 接口全部关闭后再 reject，保证函数返回/抛错时无残留子进程；
 * - 正常退出、非零退出与启动失败（如 `ENOENT`）均清理 `abort` 监听与流句柄。
 */
export function runFfmpegProcess(
  ffmpegPath: string,
  args: readonly string[],
  options: RunFfmpegOptions = {},
): Promise<FfmpegRunResult> {
  const { signal, onStderrLine } = options;
  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal));
  }

  return new Promise<FfmpegRunResult>((resolve, reject) => {
    const child = spawn(ffmpegPath, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stderrReader = createInterface({ input: child.stderr });

    let stderrHead = '';
    let stderrTail = '';
    let spawnError: Error | undefined;
    const killChild = () => {
      if (child.pid !== undefined) child.kill('SIGKILL');
    };
    signal?.addEventListener('abort', killChild, { once: true });
    if (options.onStdout) child.stdout.on('data', options.onStdout);
    else child.stdout.resume();

    stderrReader.on('line', (line) => {
      if (stderrHead.length < HEAD_DIAGNOSTICS_LIMIT) {
        stderrHead = (stderrHead + line + '\n').slice(0, HEAD_DIAGNOSTICS_LIMIT);
      }
      stderrTail = (stderrTail + line + '\n').slice(-TAIL_DIAGNOSTICS_LIMIT);
      onStderrLine?.(line);
    });

    child.once('error', (error) => {
      spawnError = error;
    });
    child.once('close', (exitCode, exitSignal) => {
      signal?.removeEventListener('abort', killChild);
      stderrReader.close();
      if (signal?.aborted) {
        reject(createAbortError(signal));
        return;
      }
      if (spawnError) {
        reject(
          new MediaAnalysisError('FFMPEG_FAILED', `FFmpeg 进程运行异常：${spawnError.message}`),
        );
        return;
      }
      resolve({ exitCode, exitSignal, stderrHead, stderrTail });
    });
  });
}

/** 从 FFmpeg 的 `Stream #0:... Video:` / `Audio:` 声明行提取编码器短名（如 `av1`、`h264`）。 */
export function extractStreamCodecName(
  line: string,
  streamType: 'video' | 'audio',
): string | undefined {
  if (streamType === 'video') {
    if (/\(attached pic\)/i.test(line)) return undefined;
    const match = /Stream #0:\d+[^\n]*:\s*Video:\s*([a-zA-Z0-9_+-]+)/.exec(line);
    return match?.[1]?.toLowerCase();
  }
  const match = /Stream #0:\d+[^\n]*:\s*Audio:\s*([a-zA-Z0-9_+-]+)/.exec(line);
  return match?.[1]?.toLowerCase();
}

const UNSUPPORTED_CODEC_PATTERNS = [
  /Your platform doesn't support hardware accelerated .+ decoding/i,
  /Decoder \(codec [^)]+\) not found/i,
  /No decoder for stream/i,
  /Unsupported codec/i,
  /Unknown decoder/i,
] as const;

function extractUnsupportedCodecName(
  stderrCombined: string,
  detectedCodec?: string,
): string | undefined {
  const codecFromNotFound = /Decoder \(codec ([^)]+)\) not found/i
    .exec(stderrCombined)?.[1]
    ?.trim()
    .toLowerCase();
  const codecFromHwAccel = /hardware accelerated\s+([a-zA-Z0-9_+-]+)\s+decoding/i
    .exec(stderrCombined)?.[1]
    ?.toLowerCase();
  const codecFromDecTag = /\[dec:([a-zA-Z0-9_+-]+)\s*@/.exec(stderrCombined)?.[1]?.toLowerCase();
  return codecFromNotFound ?? codecFromHwAccel ?? codecFromDecTag ?? detectedCodec;
}

function matchesUnsupportedCodecPattern(stderrCombined: string): boolean {
  if (UNSUPPORTED_CODEC_PATTERNS.some((pattern) => pattern.test(stderrCombined))) return true;
  return (
    /Error submitting packet to decoder:\s*Function not implemented/i.test(stderrCombined) &&
    /Failed to get pixel format|Get current frame error|Decode error rate/i.test(stderrCombined)
  );
}

/**
 * 判断 FFmpeg 失败是否由不支持的编解码器导致，并返回明确中文错误。
 * 覆盖无软件解码器（如随包 LGPL FFmpeg 缺失 AV1 软解，仅报硬件解码不可用 / Function not implemented）、
 * `Decoder (codec ...) not found`、`No decoder for stream`、`Unsupported codec` 等典型场景。
 */
export function detectUnsupportedCodecError(
  stderrCombined: string,
  streamType: 'video' | 'audio',
  detectedCodec?: string,
): MediaAnalysisError | undefined {
  if (!matchesUnsupportedCodecPattern(stderrCombined)) return undefined;
  const codec = extractUnsupportedCodecName(stderrCombined, detectedCodec);
  const mediaLabel = streamType === 'video' ? '视频' : '音频';
  const message = codec
    ? `该${mediaLabel}编码（${codec}）当前无法解码`
    : `该${mediaLabel}编码当前无法解码`;
  return new MediaAnalysisError(
    'UNSUPPORTED_CODEC',
    message,
    codec !== undefined ? { codec } : undefined,
  );
}

/** 将 `HH:MM:SS.xx` 形式的时间戳字符串解析为秒数；格式不合法时返回 `undefined`。 */
export function parseHmsTimestampSeconds(text: string): number | undefined {
  const match = /(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(text);
  if (!match) return undefined;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || !Number.isFinite(seconds)) {
    return undefined;
  }
  return hours * 3600 + minutes * 60 + seconds;
}

/** 提取诊断日志末尾最具信息量的几行，避免把冗长 FFmpeg 日志直接暴露给上层。 */
export function summarizeFfmpegErrorTail(stderrTail: string): string {
  const lines = stderrTail
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.slice(-6).join(' | ');
}
