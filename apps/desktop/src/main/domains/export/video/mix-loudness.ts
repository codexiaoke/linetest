import { spawn } from 'node:child_process';
import type { VerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';
import { parseLoudnessMetrics } from '../export-verify.js';
import { fitMix, mixFilterArgs } from './audio-mix-args.js';
import { withHeartbeat, type AudioInput, type MixAdjustment } from './types.js';

interface MeasureOptions {
  readonly targetLufs: number | undefined;
  readonly outputSamples?: number | undefined;
  readonly signal: AbortSignal;
  readonly heartbeat?: (() => void) | undefined;
}

async function scanMix(ffmpeg: VerifiedFfmpeg, args: string[], signal: AbortSignal) {
  signal.throwIfAborted();
  const child = spawn(ffmpeg.command, args, {
    env: ffmpeg.env,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  // 长片只保留最后的 EBU 汇总和错误信息，避免逐帧日志和输入流描述撑满缓冲区。
  let tail = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    tail = (tail + chunk).slice(-8192);
  });
  const stop = () => {
    if (child.pid) child.kill('SIGKILL');
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    signal.throwIfAborted();
    if (code !== 0) throw new Error('FFmpeg 响度测量失败：' + (tail.trim() || code));
    return parseLoudnessMetrics(tail);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

/** 先将完整混音送入空输出测量，不落盘。未开启或无音轨时不启动额外进程。 */
export async function measureMix(
  ffmpeg: VerifiedFfmpeg,
  inputs: AudioInput[],
  options: MeasureOptions,
): Promise<MixAdjustment | undefined> {
  const { targetLufs, outputSamples, signal, heartbeat } = options;
  if (targetLufs === undefined || !inputs.length) return;
  const args = [
    '-nostdin',
    '-hide_banner',
    '-nostats',
    ...mixFilterArgs(inputs, 0, [...fitMix(outputSamples), 'ebur128=peak=true:framelog=verbose']),
    '-map',
    '[mix]',
    '-f',
    'null',
    '-',
  ];
  const { lufs, truePeakDb } = await withHeartbeat(heartbeat, signal, () =>
    scanMix(ffmpeg, args, signal),
  );
  if (lufs === undefined || truePeakDb === undefined)
    throw new Error('FFmpeg 未返回完整的混音响度和真峰值');
  // R128 不足一个 400ms 测量块时报 -70 LUFS。极弱底噪和静音保持原电平，短促高峰仍需保护。
  const gainDb =
    lufs <= -60 || truePeakDb === -Infinity ? 0 : Number((targetLufs - lufs).toFixed(2));
  return { gainDb, limitPeak: truePeakDb + gainDb > -1.5 };
}
