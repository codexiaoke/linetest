import type { ExportTimingRecorder } from '../export-timing.js';
import type { FrameRasterizer, RawCaptureResult } from '../rasterizer/types.js';
import { exposeMotion, hasMotion } from './motion-blur.js';
import type { ExportScenes } from './types.js';

/** FFmpeg 原始像素管道的异步写队列上限（帧数与字节数），实现截帧与写管流水线并行同时严控内存。 */
const MAX_PIPE_IN_FLIGHT_WRITES = 4;
const MAX_PIPE_PENDING_BYTES = 48 * 1024 * 1024;

export function raceAbort<T>(signal: AbortSignal, task: Promise<T>): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    task.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/**
 * 有界异步管道写入器：在不超过 `maxInFlight` 帧与 `maxPendingBytes` 字节的前提下，
 * 允许渲染下一帧与写入当前帧到 FFmpeg stdin 流水线重叠；取消或写入失败时立即中止并不留未处理拒绝。
 */
export function createBoundedPipeWriter(
  stdin: NodeJS.WritableStream,
  signal: AbortSignal,
  limits: { maxInFlight?: number; maxPendingBytes?: number } = {},
) {
  const maxInFlight = limits.maxInFlight ?? MAX_PIPE_IN_FLIGHT_WRITES;
  const maxPendingBytes = limits.maxPendingBytes ?? MAX_PIPE_PENDING_BYTES;
  const queue: Promise<void>[] = [];
  let pendingBytes = 0;
  let firstError: Error | undefined;

  return {
    async write(chunk: Buffer): Promise<void> {
      if (firstError) throw firstError;
      signal.throwIfAborted();
      while (
        queue.length >= maxInFlight ||
        (queue.length > 0 && pendingBytes + chunk.byteLength > maxPendingBytes)
      ) {
        const oldest = queue[0];
        if (!oldest) break;
        await raceAbort(signal, oldest);
        if (firstError) throw firstError;
      }
      signal.throwIfAborted();
      pendingBytes += chunk.byteLength;
      const task = new Promise<void>((resolve, reject) => {
        stdin.write(chunk, (error) => {
          pendingBytes = Math.max(0, pendingBytes - chunk.byteLength);
          const idx = queue.indexOf(task);
          if (idx >= 0) queue.splice(idx, 1);
          if (error) {
            firstError ??= error;
            reject(error);
          } else {
            resolve();
          }
        });
      });
      // 防止取消或后续帧失败时队内并发写触发 unhandledRejection。
      task.catch(() => {});
      queue.push(task);
    },
    async flush(): Promise<void> {
      while (queue.length > 0) {
        const oldest = queue[0];
        if (!oldest) break;
        await raceAbort(signal, oldest);
        if (firstError) throw firstError;
      }
      if (firstError) throw firstError;
      signal.throwIfAborted();
    },
  };
}

export interface WriteFramesInput {
  readonly scenes: ExportScenes;
  readonly motionBlur?: boolean;
  readonly rasterizer: FrameRasterizer;
  readonly signal: AbortSignal;
  readonly write: (frame: number, png: Buffer, changed: boolean) => Promise<void>;
  readonly progress: (fraction: number) => void;
  readonly useRawCapture?: boolean;
  readonly preferFastCanvasEncode?: boolean | undefined;
  readonly startFrame?: number | undefined;
  readonly endFrame?: number | undefined;
  readonly timing?: ExportTimingRecorder | undefined;
}

async function evaluateFrameTimed(
  { scenes, rasterizer: { callPage }, timing }: WriteFramesInput | WriteFramesRawInput,
  index: number,
  exportCenter = false,
) {
  const sample = exportCenter ? { offsetTicks: 0, exportCenter } : undefined;
  return timing
    ? timing.measure('evalFrameMs', () => scenes.evaluateAt(index, 'export', callPage, sample))
    : scenes.evaluateAt(index, 'export', callPage, sample);
}

async function writeFrameTimed(
  timing: ExportTimingRecorder | undefined,
  write: (frame: number, bytes: Buffer, changed: boolean) => Promise<void>,
  offset: number,
  payload: { bytes: Buffer; changed: boolean },
): Promise<void> {
  if (timing) {
    await timing.measure('pipeWriteMs', () => write(offset, payload.bytes, payload.changed));
  } else {
    await write(offset, payload.bytes, payload.changed);
  }
}

/** 多次采样不能让单张画布直接送进编码器，先统一合成预乘位图。 */
function writeBlurredPng(
  input: WriteFramesInput,
  bitmapToPng: (bytes: Buffer) => Buffer,
  pngToBitmap: (bytes: Buffer) => Buffer,
) {
  const { rasterizer, write } = input;
  // FFmpeg 原始管道出错后必须能绕开 captureRaw。WebCodecs 可直接抓位图，避免重复 PNG 编解码。
  const captureRaw =
    input.useRawCapture && rasterizer.captureRaw
      ? rasterizer.captureRaw
      : async (html: string) => pngToBitmap(await rasterizer.capture(html));
  let last: Buffer | undefined;
  let encoded: Buffer | undefined;
  return writeFramesRaw({
    ...input,
    captureRaw,
    write: (index, bytes) => {
      const changed = last !== bytes;
      if (changed || !encoded) encoded = bitmapToPng(bytes);
      last = bytes;
      return write(index, encoded, changed);
    },
  });
}
/** PNG 路径及 WebCodecs 路径通用的逐帧渲染写管循环。 */
export async function writeFrames(input: WriteFramesInput): Promise<void> {
  const { bitmapToPng, pngToBitmap } = input.rasterizer;
  if (input.motionBlur && bitmapToPng && pngToBitmap)
    return writeBlurredPng(input, bitmapToPng, pngToBitmap);
  return writeInstantFrames(input);
}

async function writeInstantFrames(input: WriteFramesInput) {
  const { scenes, rasterizer, signal, write, progress, timing } = input;
  const preferFast = input.preferFastCanvasEncode ?? false;
  const safeStart = Math.max(0, input.startFrame ?? 0);
  const safeEnd = Math.max(safeStart + 1, input.endFrame ?? scenes.totalFrames);
  const total = safeEnd - safeStart;
  timing?.setTotalFrames(total);

  let previousHtml: string | undefined;
  let png: Buffer | undefined;
  for (let offset = 0; offset < total; offset++) {
    signal.throwIfAborted();
    const frame = await evaluateFrameTimed(input, safeStart + offset);
    if (preferFast && safeStart === 0 && (await frame.encodeSurface())) {
      // 通用位图复用只覆盖连续的通用静帧；从直通切回时重新提交 PNG。
      previousHtml = undefined;
      png = undefined;
      timing?.recordRenderedFrame();
    } else {
      const html = await frame.renderHtml();
      // Chromium 静止时可能没有新 paint；重复送入同一位图，不能据重绘次数推算时长。
      const changed = html !== previousHtml;
      if (changed || !png) {
        png = await rasterizer.capture(html);
        timing?.recordRenderedFrame();
      } else {
        timing?.recordReusedFrame();
      }
      signal.throwIfAborted();
      await writeFrameTimed(timing, write, offset, { bytes: png, changed });
      previousHtml = html;
    }
    progress((offset + 1) / total);
  }
}

export interface WriteFramesRawInput {
  readonly scenes: ExportScenes;
  readonly motionBlur?: boolean;
  readonly rasterizer: FrameRasterizer;
  readonly captureRaw: NonNullable<FrameRasterizer['captureRaw']>;
  readonly signal: AbortSignal;
  readonly write: (frame: number, bytes: Buffer, changed: boolean) => Promise<void>;
  readonly progress: (fraction: number) => void;
  readonly startFrame?: number | undefined;
  readonly endFrame?: number | undefined;
  readonly timing?: ExportTimingRecorder | undefined;
}

function unwrapRawCapture(result: Buffer | RawCaptureResult): RawCaptureResult {
  return Buffer.isBuffer(result) ? { bytes: result, reused: false } : result;
}

interface RawFrameCache {
  inline: boolean;
  previousHtml: string | undefined;
  cachedBytes: Buffer | undefined;
}

async function captureRawFrameStep(
  frame: Awaited<ReturnType<ExportScenes['evaluateAt']>>,
  captureRaw: NonNullable<FrameRasterizer['captureRaw']>,
  cache: RawFrameCache,
  timing: ExportTimingRecorder | undefined,
): Promise<{ bytes: Buffer; changed: boolean }> {
  const inlinePlan = cache.inline ? await frame.renderInlinePlan() : undefined;
  if (inlinePlan && inlinePlan.surfaces.length > 0) {
    // 含动态 Canvas 2D / Three.js 表面：在离屏页就地挂载绘制并直接抓取原始 BGRA。
    const captured = unwrapRawCapture(await captureRaw(inlinePlan.html, inlinePlan.surfaces));
    cache.cachedBytes = captured.bytes;
    cache.previousHtml = undefined;
    if (captured.reused) timing?.recordReusedFrame();
    else timing?.recordRenderedFrame();
    return { bytes: captured.bytes, changed: !captured.reused };
  }
  const html = inlinePlan ? inlinePlan.html : await frame.renderHtml();
  const changed = html !== cache.previousHtml;
  if (changed || !cache.cachedBytes) {
    const captured = unwrapRawCapture(await captureRaw(html));
    cache.cachedBytes = captured.bytes;
    if (captured.reused) timing?.recordReusedFrame();
    else timing?.recordRenderedFrame();
  } else {
    timing?.recordReusedFrame();
  }
  cache.previousHtml = html;
  return { bytes: cache.cachedBytes, changed };
}

/** 原始 BGRA 零 PNG 极速路径的逐帧渲染写管循环。 */
export async function writeFramesRaw(input: WriteFramesRawInput): Promise<void> {
  const { scenes, rasterizer, captureRaw, signal, write, progress, timing } = input;
  const safeStart = Math.max(0, input.startFrame ?? 0);
  const safeEnd = Math.max(safeStart + 1, input.endFrame ?? scenes.totalFrames);
  const total = safeEnd - safeStart;
  timing?.setTotalFrames(total);

  let previous: Buffer | undefined;
  const cache: RawFrameCache = {
    inline: captureRaw === rasterizer.captureRaw,
    previousHtml: undefined,
    cachedBytes: undefined,
  };
  for (let offset = 0; offset < total; offset++) {
    signal.throwIfAborted();
    const frame = await evaluateFrameTimed(
      input,
      safeStart + offset,
      Boolean(input.motionBlur && previous),
    );
    const payload = await captureRawFrameStep(frame, captureRaw, cache, timing);
    const center = payload.bytes;
    if (
      input.motionBlur &&
      previous &&
      !frame.frame.transitionExposed &&
      hasMotion(previous, center, frame.frame.viewport.widthPx)
    ) {
      const sample = async (offsetTicks: number) => {
        signal.throwIfAborted();
        const sampled = await scenes.evaluateAt(safeStart + offset, 'export', rasterizer.callPage, {
          offsetTicks,
        });
        return (await captureRawFrameStep(sampled, captureRaw, cache, undefined)).bytes;
      };
      const protectedLayers = frame.frame.layers.some(
        (l) =>
          l.trackKind === 'voice' ||
          l.trackKind === 'cue' ||
          l.elements.some((e) =>
            e.parts.some((p) => p.kind === 'svg' && p.markup.includes('data-lt-pointer=')),
          ),
      );
      const base = protectedLayers ? await sample(0) : center;
      payload.bytes = await exposeMotion(center, base, sample, {
        fps: scenes.prepared.fps,
        width: frame.frame.viewport.widthPx,
      });
      payload.changed = true;
    }
    previous = center;
    signal.throwIfAborted();
    await writeFrameTimed(timing, write, offset, payload);
    progress((offset + 1) / total);
  }
}
