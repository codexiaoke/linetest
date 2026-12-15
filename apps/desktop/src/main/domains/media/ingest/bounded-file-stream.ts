import type { FileHandle } from 'node:fs/promises';

/** 单次流式分块读取字节数（64 KiB），避免整段视频驻留内存。 */
const STREAM_CHUNK_BYTES = 64 * 1024;

/** 媒体流两次 pull 之间的最大空闲等待时间（30 秒）；超时自动关闭文件句柄并结束流，防止消费端放弃读取导致句柄泄漏。 */
export const STREAM_IDLE_TIMEOUT_MS = 30_000;

/** 流式读取期间触发句柄 fstat 复核的累计字节阈值（4 MiB）。 */
export const STREAM_FSTAT_INTERVAL_BYTES = 4 * 1024 * 1024;

/** 流式读取期间触发句柄 fstat 复核的累计分块阈值（64 块 × 64 KiB = 4 MiB）。 */
export const STREAM_FSTAT_INTERVAL_CHUNKS = 64;

/** 媒体协议处理器可选运行参数（缺省采用正式常量，测试可覆盖超时或复核节流阈值）。 */
export interface MediaProtocolHandlerOptions {
  idleTimeoutMs?: number;
  fstatIntervalBytes?: number;
  fstatIntervalChunks?: number;
}

export interface BoundedFileStreamInput {
  readonly handle: FileHandle;
  readonly start: number;
  readonly end: number;
  readonly isStillValid: () => boolean;
  readonly verifyFileUnchanged?: (() => Promise<boolean>) | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly options: Required<MediaProtocolHandlerOptions>;
}

interface StreamContext {
  readonly input: BoundedFileStreamInput;
  offset: number;
  closed: boolean;
  settled: boolean;
  pendingClose: Promise<void> | undefined;
  activeOp: Promise<unknown> | undefined;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
  controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  chunksSinceFstat: number;
  bytesSinceFstat: number;
}

function clearIdleTimer(ctx: StreamContext): void {
  if (ctx.idleTimer !== undefined) {
    clearTimeout(ctx.idleTimer);
    ctx.idleTimer = undefined;
  }
}

function abortReason(ctx: StreamContext): Error {
  const reason = ctx.input.signal?.reason;
  return reason instanceof Error ? reason : new Error('媒体流读取已取消');
}

function errorStream(ctx: StreamContext, error: unknown): void {
  if (ctx.settled || !ctx.controller) return;
  ctx.settled = true;
  try {
    ctx.controller.error(error);
  } catch {
    // 流可能已被消费端取消或关闭。
  }
}

function closeStream(ctx: StreamContext): void {
  if (ctx.settled || !ctx.controller) return;
  ctx.settled = true;
  try {
    ctx.controller.close();
  } catch {
    // 流可能已被消费端取消或关闭。
  }
}

function closeHandle(ctx: StreamContext): Promise<void> {
  if (!ctx.pendingClose) {
    ctx.closed = true;
    clearIdleTimer(ctx);
    ctx.pendingClose = (async () => {
      try {
        await ctx.activeOp;
      } catch {
        // 忽略取消期间在途单块操作异常，确保底层描述符一定释放。
      }
      await ctx.input.handle.close();
    })();
  }
  return ctx.pendingClose;
}

async function cleanupStream(ctx: StreamContext, onAbort: () => void): Promise<void> {
  clearIdleTimer(ctx);
  ctx.input.signal?.removeEventListener('abort', onAbort);
  try {
    await closeHandle(ctx);
  } catch {
    // 吞掉底层句柄关闭异常，避免取消/中止链路产生未处理的 rejection。
  }
}

function resetIdleTimer(ctx: StreamContext, onAbort: () => void): void {
  clearIdleTimer(ctx);
  if (ctx.closed || ctx.settled) return;
  ctx.idleTimer = setTimeout(() => {
    ctx.idleTimer = undefined;
    ctx.input.signal?.removeEventListener('abort', onAbort);
    errorStream(ctx, new Error('媒体流空闲超时'));
    void closeHandle(ctx).catch(() => {});
  }, ctx.input.options.idleTimeoutMs);
}

async function failStream(ctx: StreamContext, onAbort: () => void, error: unknown): Promise<void> {
  await cleanupStream(ctx, onAbort);
  errorStream(ctx, error);
}

async function runPeriodicFstatCheck(
  ctx: StreamContext,
  bytesRead: number,
): Promise<string | undefined> {
  const { verifyFileUnchanged, options } = ctx.input;
  if (!verifyFileUnchanged) return undefined;
  ctx.chunksSinceFstat += 1;
  ctx.bytesSinceFstat += bytesRead;
  if (
    ctx.chunksSinceFstat < options.fstatIntervalChunks &&
    ctx.bytesSinceFstat < options.fstatIntervalBytes
  ) {
    return undefined;
  }
  ctx.chunksSinceFstat = 0;
  ctx.bytesSinceFstat = 0;
  const verifyPromise = verifyFileUnchanged();
  ctx.activeOp = verifyPromise;
  const unchanged = await verifyPromise;
  ctx.activeOp = undefined;
  if (ctx.closed || ctx.input.signal?.aborted) return 'aborted';
  return unchanged ? undefined : 'changed';
}

async function ensureStreamHealthy(ctx: StreamContext, onAbort: () => void): Promise<boolean> {
  if (ctx.closed || ctx.input.signal?.aborted) {
    await failStream(ctx, onAbort, abortReason(ctx));
    return false;
  }
  if (!ctx.input.isStillValid()) {
    await failStream(ctx, onAbort, new Error('读取期间作品或素材登记已变更'));
    return false;
  }
  return true;
}

async function handleFstatResult(
  ctx: StreamContext,
  bytesRead: number,
  onAbort: () => void,
): Promise<boolean> {
  const fstatOutcome = await runPeriodicFstatCheck(ctx, bytesRead);
  if (fstatOutcome === 'aborted') {
    await failStream(ctx, onAbort, abortReason(ctx));
    return false;
  }
  if (fstatOutcome === 'changed') {
    await failStream(ctx, onAbort, new Error('读取期间媒体文件已变更'));
    return false;
  }
  return true;
}

async function pullBoundedChunk(
  ctx: StreamContext,
  controller: ReadableStreamDefaultController<Uint8Array>,
  onAbort: () => void,
): Promise<void> {
  ctx.controller = controller;
  clearIdleTimer(ctx);
  if (!(await ensureStreamHealthy(ctx, onAbort))) return;
  const left = ctx.input.end - ctx.offset + 1;
  if (left <= 0) {
    await cleanupStream(ctx, onAbort);
    closeStream(ctx);
    return;
  }
  const toRead = Math.min(STREAM_CHUNK_BYTES, left);
  const buffer = new Uint8Array(toRead);
  try {
    const readPromise = ctx.input.handle.read(buffer, 0, toRead, ctx.offset);
    ctx.activeOp = readPromise;
    const { bytesRead } = await readPromise;
    ctx.activeOp = undefined;
    if (!(await ensureStreamHealthy(ctx, onAbort))) return;
    if (bytesRead <= 0) {
      await cleanupStream(ctx, onAbort);
      closeStream(ctx);
      return;
    }
    if (!(await handleFstatResult(ctx, bytesRead, onAbort))) return;
    ctx.offset += bytesRead;
    if (ctx.settled) {
      await cleanupStream(ctx, onAbort);
      return;
    }
    controller.enqueue(bytesRead === toRead ? buffer : buffer.subarray(0, bytesRead));
    if (ctx.input.end - ctx.offset + 1 <= 0) {
      await cleanupStream(ctx, onAbort);
      closeStream(ctx);
    } else {
      resetIdleTimer(ctx, onAbort);
    }
  } catch (error) {
    ctx.activeOp = undefined;
    await failStream(ctx, onAbort, error);
  }
}

/**
 * 基于已打开的只读 FileHandle 创建分块字节流。
 * 每次分块前复核作品与素材有效性，按阈值节流对句柄 fstat 复核磁盘未变更；
 * 流结束、消费者取消、请求中止或空闲超时时串行等待在途单块操作并确定性关闭句柄，且绝不让消费端挂起或产生未处理的 rejection。
 */
export function createBoundedFileStream(input: BoundedFileStreamInput): ReadableStream<Uint8Array> {
  const ctx: StreamContext = {
    input,
    offset: input.start,
    closed: false,
    settled: false,
    pendingClose: undefined,
    activeOp: undefined,
    idleTimer: undefined,
    controller: undefined,
    chunksSinceFstat: 0,
    bytesSinceFstat: 0,
  };
  const onAbort = () => {
    clearIdleTimer(ctx);
    errorStream(ctx, abortReason(ctx));
    void closeHandle(ctx).catch(() => {});
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      ctx.controller = controller;
      if (input.signal?.aborted) {
        onAbort();
        return;
      }
      input.signal?.addEventListener('abort', onAbort, { once: true });
      resetIdleTimer(ctx, onAbort);
    },
    pull(controller) {
      return pullBoundedChunk(ctx, controller, onAbort);
    },
    async cancel() {
      ctx.settled = true;
      await cleanupStream(ctx, onAbort);
    },
  });
}
