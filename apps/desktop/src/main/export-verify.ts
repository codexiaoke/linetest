import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { promisify } from 'node:util';
import { findVerifiedFfmpeg } from './ffmpeg-bin.js';

const run = promisify(execFile);

export interface ExportVerificationOptions {
  readonly expectedWidthPx?: number | undefined;
  readonly expectedHeightPx?: number | undefined;
  readonly expectedFps?: number | undefined;
  readonly expectAudio?: boolean | undefined;
  readonly targetLufs?: number | undefined;
  readonly ffmpegPath?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface ExportVerificationResult {
  readonly ok: boolean;
  readonly widthPx?: number | undefined;
  readonly heightPx?: number | undefined;
  readonly fps?: number | undefined;
  readonly durationSec?: number | undefined;
  readonly audioDurationSec?: number | undefined;
  readonly durationDriftMs?: number | undefined;
  readonly lufs?: number | undefined;
  readonly truePeakDb?: number | undefined;
  readonly blackSegments: number;
  readonly sizeBytes: number;
  readonly warnings: string[];
}

function parseClockSeconds(hh: string, mm: string, ss: string): number {
  return Math.round((Number(hh) * 3600 + Number(mm) * 60 + Number(ss)) * 1000) / 1000;
}

/** 从 FFmpeg `blackdetect + ebur128` 标准错误日志解析实文件画幅、时长、响度与黑场信息。 */
export function parseFfmpegVerifyOutput(
  stderr: string,
  sizeBytes: number,
  options: ExportVerificationOptions = {},
): ExportVerificationResult {
  const warnings: string[] = [];

  // 解析容器总时长：Duration: 00:00:55.10
  const durMatch = /Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(stderr);
  const durationSec = durMatch
    ? parseClockSeconds(durMatch[1] ?? '0', durMatch[2] ?? '0', durMatch[3] ?? '0')
    : undefined;

  // 解析视频流分辨率与帧率：Stream #0:0...: Video: ..., 1920x1080 ..., 30 fps
  const videoLine = /Stream #\d+:\d+[^\n]*Video:[^\n]+/.exec(stderr)?.[0];
  let widthPx: number | undefined;
  let heightPx: number | undefined;
  let fps: number | undefined;
  if (videoLine) {
    const dim = /,\s*(\d{2,5})x(\d{2,5})(?:\s|,|\[)/.exec(videoLine);
    if (dim) {
      widthPx = Number(dim[1]);
      heightPx = Number(dim[2]);
    }
    const fpsMatch = /(\d+(?:\.\d+)?)\s*fps/.exec(videoLine);
    if (fpsMatch) fps = Math.round(Number(fpsMatch[1]) * 100) / 100;
  }

  const hasAudioStream = /Stream #\d+:\d+[^\n]*Audio:/.test(stderr);

  // 解析 ebur128 Summary 块中的综合响度 I 与真峰值 Peak
  const summaryIdx = stderr.lastIndexOf('Summary:');
  const summary = summaryIdx >= 0 ? stderr.slice(summaryIdx) : stderr;
  const lufsMatch = /\bI:\s*(-?\d+(?:\.\d+)?)\s*LUFS/.exec(summary);
  const peakMatch = /\bPeak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/.exec(summary);
  const lufs = lufsMatch ? Number(lufsMatch[1]) : undefined;
  const truePeakDb = peakMatch ? Number(peakMatch[1]) : undefined;

  // 解析黑场区间数（blackdetect）
  const blackMatches = stderr.match(/black_duration:\s*\d+(?:\.\d+)?/g);
  const blackSegments = blackMatches?.length ?? 0;

  // 音画时长核对：若末尾进位有 out_time 可作交叉参考，否则按容器时长
  const timeMatches = [...stderr.matchAll(/time=(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/g)];
  const lastOut = timeMatches[timeMatches.length - 1];
  const decodedSec = lastOut
    ? parseClockSeconds(lastOut[1] ?? '0', lastOut[2] ?? '0', lastOut[3] ?? '0')
    : undefined;
  const audioDurationSec = hasAudioStream ? (decodedSec ?? durationSec) : undefined;
  const durationDriftMs =
    durationSec !== undefined && audioDurationSec !== undefined
      ? Math.round(Math.abs(durationSec - audioDurationSec) * 1000)
      : undefined;

  if (!videoLine || widthPx === undefined || heightPx === undefined) {
    warnings.push('未能解析成片视频流尺寸');
  } else {
    if (
      options.expectedWidthPx !== undefined &&
      options.expectedHeightPx !== undefined &&
      (widthPx !== options.expectedWidthPx || heightPx !== options.expectedHeightPx)
    ) {
      warnings.push(
        `实际分辨率 ${widthPx}×${heightPx} 与目标 ${options.expectedWidthPx}×${options.expectedHeightPx} 不一致`,
      );
    }
    if (
      options.expectedFps !== undefined &&
      fps !== undefined &&
      Math.abs(fps - options.expectedFps) > 0.5
    ) {
      warnings.push(`实际帧率 ${fps} fps 与目标 ${options.expectedFps} fps 偏差过大`);
    }
  }

  if (options.expectAudio && !hasAudioStream) {
    warnings.push('预期包含音轨但导出文件未检出音频流');
  }

  if (lufs !== undefined && Number.isFinite(lufs)) {
    if (lufs <= -40) {
      warnings.push(`成片响度过低（${lufs.toFixed(1)} LUFS），疑似静音或音轨未混入`);
    } else if (options.targetLufs !== undefined && Math.abs(lufs - options.targetLufs) > 3.5) {
      warnings.push(
        `综合响度 ${lufs.toFixed(1)} LUFS 偏离目标 ${options.targetLufs.toFixed(1)} LUFS 超过 3.5 LU`,
      );
    }
  }
  if (truePeakDb !== undefined && Number.isFinite(truePeakDb) && truePeakDb > -0.2) {
    warnings.push(`音频真峰值 ${truePeakDb.toFixed(1)} dBFS 接近削波上限`);
  }
  if (blackSegments > 0) {
    warnings.push(`检出 ${blackSegments} 处持续 ≥ 0.4 秒的黑场画面`);
  }
  if (durationDriftMs !== undefined && durationDriftMs > 300) {
    warnings.push(`解码时长与封装时长偏差 ${durationDriftMs} ms`);
  }

  return {
    ok: warnings.length === 0,
    ...(widthPx !== undefined ? { widthPx } : {}),
    ...(heightPx !== undefined ? { heightPx } : {}),
    ...(fps !== undefined ? { fps } : {}),
    ...(durationSec !== undefined ? { durationSec } : {}),
    ...(audioDurationSec !== undefined ? { audioDurationSec } : {}),
    ...(durationDriftMs !== undefined ? { durationDriftMs } : {}),
    ...(lufs !== undefined && Number.isFinite(lufs) ? { lufs } : {}),
    ...(truePeakDb !== undefined && Number.isFinite(truePeakDb) ? { truePeakDb } : {}),
    blackSegments,
    sizeBytes,
    warnings,
  };
}

/** 导出写盘后立即用随包 LGPL FFmpeg 对真实成片做一次快速核验（画幅、帧率、响度与黑场）。 */
export async function verifyExportArtifact(
  filePath: string,
  options: ExportVerificationOptions = {},
): Promise<ExportVerificationResult | undefined> {
  let sizeBytes: number;
  try {
    sizeBytes = statSync(filePath).size;
  } catch {
    return undefined;
  }
  if (sizeBytes <= 0) {
    return {
      ok: false,
      blackSegments: 0,
      sizeBytes: 1,
      warnings: ['导出文件为空（0 字节）'],
    };
  }

  let ffmpeg;
  try {
    ffmpeg = await findVerifiedFfmpeg(options.ffmpegPath, options.signal);
  } catch {
    return undefined;
  }
  if (!ffmpeg) return undefined;

  const args = [
    '-nostdin',
    '-hide_banner',
    '-i',
    filePath,
    '-vf',
    'blackdetect=d=0.4:pix_th=0.05',
    ...(options.expectAudio === false ? ['-an'] : ['-af', 'ebur128=peak=true']),
    '-f',
    'null',
    '-',
  ];

  const query = run(ffmpeg.command, args, {
    env: ffmpeg.env,
    timeout: 25_000,
    maxBuffer: 4 * 1024 * 1024,
    killSignal: 'SIGKILL',
  });
  const onAbort = () => {
    if (query.child.pid) query.child.kill('SIGKILL');
  };
  options.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const { stderr } = await query;
    return parseFfmpegVerifyOutput(stderr, sizeBytes, options);
  } catch (err) {
    options.signal?.throwIfAborted();
    // 若成片本身无音轨导致 -af ebur128 报错，降级为纯视频流核验再试一次。
    const rawStderr =
      err && typeof err === 'object' && 'stderr' in err && typeof err.stderr === 'string'
        ? err.stderr
        : '';
    if (rawStderr.includes('Video:')) {
      return parseFfmpegVerifyOutput(rawStderr, sizeBytes, options);
    }
    return undefined;
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
  }
}
