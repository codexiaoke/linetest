import { constants, lstatSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { IdSchema, LINETEST_MEDIA_SCHEME } from '@linetest/contracts';
import type { FileIdentity } from './asset-ingest.js';

/** 单次流式分块读取字节数（64 KiB），避免整段视频驻留内存。 */
const STREAM_CHUNK_BYTES = 64 * 1024;

/** 媒体流两次 pull 之间的最大空闲等待时间（30 秒）；超时自动关闭文件句柄并结束流，防止消费端放弃读取导致句柄泄漏。 */
export const STREAM_IDLE_TIMEOUT_MS = 30_000;

/** 流式读取期间触发句柄 fstat 复核的累计字节阈值（4 MiB）。 */
export const STREAM_FSTAT_INTERVAL_BYTES = 4 * 1024 * 1024;

/** 流式读取期间触发句柄 fstat 复核的累计分块阈值（64 块 × 64 KiB = 4 MiB）。 */
export const STREAM_FSTAT_INTERVAL_CHUNKS = 64;

/**
 * 协议仅注册在作品窗口专用会话（linetest-workbench）上，不暴露给离屏或外部会话，
 * 返回通配 CORS 头仅用于允许 file:// 或 http://localhost 渲染页读取 <video> 像素而不触发画布污染，不扩大暴露面。
 */
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
} as const;

/** 仅匹配两类合法地址：linetest-media://asset/<assetId> 与 linetest-media://proxy/<assetId>。 */
const MEDIA_URL_PATTERN = new RegExp(
  `^${LINETEST_MEDIA_SCHEME}:\\/\\/(asset|proxy)\\/([^/?#\\\\]+)$`,
  'i',
);

/** 已解析的自定义媒体协议目标。 */
export interface ParsedMediaProtocolUrl {
  kind: 'asset' | 'proxy';
  assetId: string;
}

/** 合法的闭区间字节范围 [start, end]。 */
export interface ParsedByteRange {
  start: number;
  end: number;
}

/** HTTP Range 头解析结果：有效单段、按 RFC 9110 忽略（返回 200 全量），或不可满足（返回 416）。 */
export type ByteRangeParseResult =
  { kind: 'range'; start: number; end: number } | { kind: 'ignore' } | { kind: 'unsatisfiable' };

/** 宿主解析媒体流句柄后的鉴权与打开结果；ok 时句柄所有权移交给协议处理器释放。 */
export type MediaStreamResolution =
  | {
      status: 'ok';
      handle: FileHandle;
      mimeType: string;
      sizeBytes: number;
      /** 每次分块前后执行的廉价内存态检查（作品未关闭、未切换及无重计算开销的登记引用检查）。 */
      isStillValid: () => boolean;
      /** 流式读取期间节流触发（每 4 MiB 或每 64 块），复核视图/指纹登记有效性并对同一句柄 fstat 复核磁盘文件未被原地改写或追加。 */
      verifyFileUnchanged?: () => Promise<boolean>;
    }
  | { status: 'not_found' }
  | { status: 'forbidden' };

/** 由主进程控制器提供的只读媒体流解析器；与 Electron 协议层解耦，便于单测。 */
export type MediaProtocolResolver = (
  kind: 'asset' | 'proxy',
  assetId: string,
  signal?: AbortSignal,
) => Promise<MediaStreamResolution>;

/** 媒体协议处理器可选运行参数（缺省采用正式常量，测试可覆盖超时或复核节流阈值）。 */
export interface MediaProtocolHandlerOptions {
  idleTimeoutMs?: number;
  fstatIntervalBytes?: number;
  fstatIntervalChunks?: number;
}

function textResponse(status: number, body: string, extraHeaders?: Record<string, string>) {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

/**
 * 严格解析自定义媒体协议地址。
 * 直接在原始 URL 上拒绝多段路径、目录穿越、编码斜杠、查询串与凭据段，防止路径注入。
 */
export function parseMediaProtocolUrl(rawUrl: string): ParsedMediaProtocolUrl | undefined {
  const match = MEDIA_URL_PATTERN.exec(rawUrl);
  if (!match) return undefined;
  const rawKind = match[1]?.toLowerCase();
  const rawSegment = match[2];
  if ((rawKind !== 'asset' && rawKind !== 'proxy') || !rawSegment) return undefined;
  // 拒绝百分号编码的路径分隔符与 NUL，防止解码后形成路径片段。
  if (/%2f|%5c|%00/i.test(rawSegment)) return undefined;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawSegment);
  } catch {
    return undefined;
  }
  if (
    decoded === '.' ||
    decoded === '..' ||
    decoded.includes('/') ||
    decoded.includes('\\') ||
    decoded.includes('\0')
  ) {
    return undefined;
  }
  const parsedId = IdSchema.safeParse(decoded);
  if (!parsedId.success) return undefined;
  return { kind: rawKind, assetId: parsedId.data };
}

/**
 * 解析 HTTP Range 头（对齐 RFC 9110 §14.1.2）。
 * 多段或语法不合法的 Range 返回 ignore（调用方忽略 Range 并返回 200 全量）；
 * 超出文件末尾（含超过安全整数）的 end 自动截断至文件末尾；仅起点越界或空后缀不可满足时返回 unsatisfiable（416）。
 */
export function parseByteRange(rangeHeader: string, sizeBytes: number): ByteRangeParseResult {
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) return { kind: 'ignore' };
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return { kind: 'ignore' };
  const startText = match[1] ?? '';
  const endText = match[2] ?? '';
  if (!startText && !endText) return { kind: 'ignore' };

  const size = BigInt(sizeBytes);
  if (!startText) {
    const suffix = BigInt(endText);
    if (suffix === 0n || size === 0n) return { kind: 'unsatisfiable' };
    const start = suffix >= size ? 0 : Number(size - suffix);
    return { kind: 'range', start, end: sizeBytes - 1 };
  }

  const startBig = BigInt(startText);
  if (endText) {
    const endBig = BigInt(endText);
    // RFC 9110：last-pos 小于 first-pos 属于语法非法 Range，应忽略并返回 200 全量。
    if (endBig < startBig) return { kind: 'ignore' };
    if (startBig >= size) return { kind: 'unsatisfiable' };
    const end = endBig >= size ? sizeBytes - 1 : Number(endBig);
    return { kind: 'range', start: Number(startBig), end };
  }

  if (startBig >= size) return { kind: 'unsatisfiable' };
  return { kind: 'range', start: Number(startBig), end: sizeBytes - 1 };
}

/**
 * 以只读无跟随方式打开已由 proxy-manager 校验通过的 720p 代理视频文件。
 * 在同一描述符上复核单硬链、dev/ino 与索引登记字节数，防止代理缓存被软链替换或中途篡改。
 */
export async function openProxyFileForRead(proxyPath: string, expectedSizeBytes: number) {
  const expected = lstatSync(proxyPath, { bigint: true, throwIfNoEntry: false });
  if (!expected) throw new Error('代理文件不存在');
  if (!expected.isFile() || expected.nlink !== 1n) throw new Error('代理缓存必须是独立普通文件');
  const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);
  const handle = await open(proxyPath, flags);
  try {
    const stat = await handle.stat({ bigint: true });
    if (
      !stat.isFile() ||
      stat.nlink !== 1n ||
      stat.dev !== expected.dev ||
      stat.ino !== expected.ino
    ) {
      throw new Error('读取期间代理文件身份已变化');
    }
    const sizeBytes = Number(stat.size);
    if (sizeBytes !== expectedSizeBytes || !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
      throw new Error('代理文件大小与索引不一致');
    }
    const identity: FileIdentity = {
      dev: stat.dev,
      ino: stat.ino,
      size: stat.size,
      mtimeNs: stat.mtimeNs,
      ctimeNs: stat.ctimeNs,
    };
    return { handle, mimeType: 'video/mp4' as const, sizeBytes, identity };
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}

/**
 * 基于已打开的只读 FileHandle 创建分块字节流。
 * 每次分块前复核作品与素材有效性，按阈值节流对句柄 fstat 复核磁盘未变更；
 * 流结束、消费者取消、请求中止或空闲超时时串行等待在途单块操作并确定性关闭句柄，且绝不让消费端挂起或产生未处理的 rejection。
 */
function createBoundedFileStream(
  handle: FileHandle,
  start: number,
  end: number,
  isStillValid: () => boolean,
  verifyFileUnchanged: (() => Promise<boolean>) | undefined,
  signal: AbortSignal | undefined,
  options: Required<MediaProtocolHandlerOptions>,
): ReadableStream<Uint8Array> {
  let offset = start;
  const remaining = () => end - offset + 1;
  let closed = false;
  let streamSettled = false;
  let pendingClose: Promise<void> | undefined;
  let activeOp: Promise<unknown> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
  let chunksSinceFstat = 0;
  let bytesSinceFstat = 0;

  const clearIdleTimer = () => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  };

  const errorStream = (error: unknown) => {
    if (streamSettled || !streamController) return;
    streamSettled = true;
    try {
      streamController.error(error);
    } catch {
      // 流可能已被消费端取消或关闭。
    }
  };

  const closeStream = () => {
    if (streamSettled || !streamController) return;
    streamSettled = true;
    try {
      streamController.close();
    } catch {
      // 流可能已被消费端取消或关闭。
    }
  };

  const closeHandle = () => {
    if (!pendingClose) {
      closed = true;
      clearIdleTimer();
      pendingClose = (async () => {
        try {
          await activeOp;
        } catch {
          // 忽略取消期间在途单块操作异常，确保底层描述符一定释放。
        }
        await handle.close();
      })();
    }
    return pendingClose;
  };

  const abortReason = () =>
    signal?.reason instanceof Error ? signal.reason : new Error('媒体流读取已取消');

  const onAbort = () => {
    clearIdleTimer();
    errorStream(abortReason());
    void closeHandle().catch(() => {});
  };

  const cleanup = async () => {
    clearIdleTimer();
    signal?.removeEventListener('abort', onAbort);
    try {
      await closeHandle();
    } catch {
      // 吞掉底层句柄关闭异常，避免取消/中止链路产生未处理的 rejection。
    }
  };

  const resetIdleTimer = () => {
    clearIdleTimer();
    if (closed || streamSettled) return;
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      signal?.removeEventListener('abort', onAbort);
      errorStream(new Error('媒体流空闲超时'));
      void closeHandle().catch(() => {});
    }, options.idleTimeoutMs);
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      resetIdleTimer();
    },
    async pull(controller) {
      streamController = controller;
      clearIdleTimer();
      if (closed || signal?.aborted) {
        await cleanup();
        errorStream(abortReason());
        return;
      }
      if (!isStillValid()) {
        await cleanup();
        errorStream(new Error('读取期间作品或素材登记已变更'));
        return;
      }
      const left = remaining();
      if (left <= 0) {
        await cleanup();
        closeStream();
        return;
      }
      const toRead = Math.min(STREAM_CHUNK_BYTES, left);
      const buffer = new Uint8Array(toRead);
      try {
        const readPromise = handle.read(buffer, 0, toRead, offset);
        activeOp = readPromise;
        const { bytesRead } = await readPromise;
        activeOp = undefined;
        if (closed || signal?.aborted) {
          await cleanup();
          errorStream(abortReason());
          return;
        }
        if (!isStillValid()) {
          await cleanup();
          errorStream(new Error('读取期间作品或素材登记已变更'));
          return;
        }
        if (bytesRead <= 0) {
          await cleanup();
          closeStream();
          return;
        }
        chunksSinceFstat += 1;
        bytesSinceFstat += bytesRead;
        if (
          verifyFileUnchanged &&
          (chunksSinceFstat >= options.fstatIntervalChunks ||
            bytesSinceFstat >= options.fstatIntervalBytes)
        ) {
          chunksSinceFstat = 0;
          bytesSinceFstat = 0;
          const verifyPromise = verifyFileUnchanged();
          activeOp = verifyPromise;
          const unchanged = await verifyPromise;
          activeOp = undefined;
          if (closed || signal?.aborted) {
            await cleanup();
            errorStream(abortReason());
            return;
          }
          if (!unchanged) {
            await cleanup();
            errorStream(new Error('读取期间媒体文件已变更'));
            return;
          }
        }
        offset += bytesRead;
        if (streamSettled) {
          await cleanup();
          return;
        }
        controller.enqueue(bytesRead === toRead ? buffer : buffer.subarray(0, bytesRead));
        if (remaining() <= 0) {
          await cleanup();
          closeStream();
        } else {
          resetIdleTimer();
        }
      } catch (error) {
        activeOp = undefined;
        await cleanup();
        errorStream(error);
      }
    },
    async cancel() {
      streamSettled = true;
      await cleanup();
    },
  });
}

/**
 * 构建 `linetest-media://` 只读媒体协议处理器（支持 HTTP Range 206 与 HEAD）。
 * 所有响应均带 CORS 头以防止跨源 <video> 污染预览画布，且错误响应绝不泄露本机路径或底层文件系统细节。
 */
export function createMediaProtocolHandler(
  resolver: MediaProtocolResolver,
  options?: MediaProtocolHandlerOptions,
) {
  const streamOptions: Required<MediaProtocolHandlerOptions> = {
    idleTimeoutMs: options?.idleTimeoutMs ?? STREAM_IDLE_TIMEOUT_MS,
    fstatIntervalBytes: options?.fstatIntervalBytes ?? STREAM_FSTAT_INTERVAL_BYTES,
    fstatIntervalChunks: options?.fstatIntervalChunks ?? STREAM_FSTAT_INTERVAL_CHUNKS,
  };
  return async (request: Request): Promise<Response> => {
    const method = request.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      return textResponse(405, '仅支持只读媒体请求', { Allow: 'GET, HEAD' });
    }
    const parsed = parseMediaProtocolUrl(request.url);
    if (!parsed) {
      return textResponse(404, '无效的媒体地址');
    }
    let resolved: MediaStreamResolution;
    try {
      resolved = await resolver(parsed.kind, parsed.assetId, request.signal);
    } catch {
      return textResponse(403, '拒绝访问该媒体资源');
    }
    if (resolved.status === 'not_found') {
      return textResponse(404, '未找到对应的视频媒体');
    }
    if (resolved.status === 'forbidden') {
      return textResponse(403, '拒绝访问该媒体资源');
    }

    const { handle, mimeType, sizeBytes, isStillValid, verifyFileUnchanged } = resolved;
    if (request.signal?.aborted) {
      await handle.close().catch(() => {});
      return textResponse(403, '媒体流读取已取消');
    }

    const rangeHeader = request.headers.get('range');
    let range: ParsedByteRange | undefined;
    if (rangeHeader !== null) {
      const parsedRange = parseByteRange(rangeHeader, sizeBytes);
      if (parsedRange.kind === 'unsatisfiable') {
        await handle.close().catch(() => {});
        return textResponse(416, '请求的字节区间越界', {
          'Content-Range': `bytes */${sizeBytes}`,
          'Accept-Ranges': 'bytes',
        });
      }
      if (parsedRange.kind === 'range') {
        range = { start: parsedRange.start, end: parsedRange.end };
      }
    }

    if (!isStillValid()) {
      await handle.close().catch(() => {});
      return textResponse(403, '读取期间作品或素材登记已变更');
    }

    const start = range?.start ?? 0;
    const end = range?.end ?? Math.max(0, sizeBytes - 1);
    const contentLength = sizeBytes === 0 ? 0 : end - start + 1;
    const headers: Record<string, string> = {
      'Content-Type': mimeType,
      'Content-Length': String(contentLength),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
    };
    if (range) {
      headers['Content-Range'] = `bytes ${start}-${end}/${sizeBytes}`;
    }
    const status = range ? 206 : 200;

    if (method === 'HEAD' || contentLength === 0) {
      await handle.close().catch(() => {});
      return new Response(null, { status, headers });
    }

    const stream = createBoundedFileStream(
      handle,
      start,
      end,
      isStillValid,
      verifyFileUnchanged,
      request.signal,
      streamOptions,
    );
    return new Response(stream, { status, headers });
  };
}
