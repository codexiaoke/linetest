import { spawn } from 'node:child_process';
import type { VerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IEND = Buffer.from([
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

/** 从标准 PNG 的 IHDR 块解析像素宽高，以解码后的实际显示尺寸合成。 */
export function readPngSize(bytes: Buffer): { widthPx: number; heightPx: number } | undefined {
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIG)) return undefined;
  const widthPx = bytes.readUInt32BE(16);
  const heightPx = bytes.readUInt32BE(20);
  if (widthPx > 0 && heightPx > 0) return { widthPx, heightPx };
  return undefined;
}

/** 将 FFmpeg image2pipe 连续输出的 PNG 字节流精确切分为逐帧 Buffer。 */
export function splitPngStream(stream: Buffer): Buffer[] {
  const frames: Buffer[] = [];
  let offset = 0;
  while (offset < stream.length) {
    const start = stream.indexOf(PNG_SIG, offset);
    if (start < 0) break;
    const endMarker = stream.indexOf(PNG_IEND, start + PNG_SIG.length);
    if (endMarker < 0) break;
    const end = endMarker + PNG_IEND.length;
    frames.push(stream.subarray(start, end));
    offset = end;
  }
  return frames;
}

/** 进程与本次抽帧共用取消信号，终止或退出后解除监听。 */
export function runFfmpegPngPipe(
  ffmpeg: VerifiedFfmpeg,
  args: string[],
  signal: AbortSignal,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(ffmpeg.command, args, {
      windowsHide: true,
      env: ffmpeg.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks: Buffer[] = [];
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-4096);
    });
    const onAbort = () => {
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 300).unref();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (error) => {
      signal.removeEventListener('abort', onAbort);
      reject(error);
    });
    child.on('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      if (code !== 0) {
        reject(new Error('FFmpeg 抽帧失败：' + (stderr.trim() || String(code))));
        return;
      }
      resolve(Buffer.concat(chunks));
    });
  });
}
