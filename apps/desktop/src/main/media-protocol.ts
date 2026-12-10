import { constants, lstatSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { IdSchema, LINETEST_MEDIA_SCHEME } from '@linetest/contracts';

/** 单次流式分块读取字节数（64 KiB），避免整段视频驻留内存。 */
const STREAM_CHUNK_BYTES = 64 * 1024;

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

/** 宿主解析媒体流句柄后的鉴权与打开结果；ok 时句柄所有权移交给协议处理器释放。 */
export type MediaStreamResolution =
  | {
      status: 'ok';
      handle: FileHandle;
      mimeType: string;
      sizeBytes: number;
      /** 读取响应前与分块读取期间核验当前作品未切换、未关闭且素材 sha256 未变更。 */
      isStillValid: () => boolean;
    }
  | { status: 'not_found' }
  | { status: 'forbidden' };

/** 由主进程控制器提供的只读媒体流解析器；与 Electron 协议层解耦，便于单测。 */
export type MediaProtocolResolver = (
  kind: 'asset' | 'proxy',
  assetId: string,
) => Promise<MediaStreamResolution>;

function textResponse(status: number, body: string, extraHeaders?: Record<string, string>) {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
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
 * 解析单段 HTTP Range 头（RFC 9110）。
 * 支持 bytes=start-end、bytes=start- 与 bytes=-suffix；多段、语法非法或越界均返回 undefined。
 */
export function parseByteRange(
  rangeHeader: string,
  sizeBytes: number,
): ParsedByteRange | undefined {
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return undefined;
  const startText = match[1] ?? '';
  const endText = match[2] ?? '';
  if (!startText && !endText) return undefined;
  if (!startText) {
    const suffix = Number(endText);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return undefined;
    const start = Math.max(0, sizeBytes - suffix);
    return { start, end: sizeBytes - 1 };
  }
  const start = Number(startText);
  if (!Number.isSafeInteger(start) || start < 0 || start >= sizeBytes) return undefined;
  if (!endText) return { start, end: sizeBytes - 1 };
  const end = Number(endText);
  if (!Number.isSafeInteger(end) || end < start) return undefined;
  return { start, end: Math.min(end, sizeBytes - 1) };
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
    return { handle, mimeType: 'video/mp4' as const, sizeBytes };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

/**
 * 基于已打开的只读 FileHandle 创建分块字节流。
 * 每次分块前复核作品与素材有效性，流结束、消费者取消或请求中止时串行等待在途单块读取并确定性关闭句柄。
 */
function createBoundedFileStream(
  handle: FileHandle,
  start: number,
  end: number,
  isStillValid: () => boolean,
  signal?: AbortSignal,
): ReadableStream<Uint8Array> {
  let offset = start;
  const remaining = () => end - offset + 1;
  let closed = false;
  let pendingClose: Promise<void> | undefined;
  let activeRead: Promise<unknown> | undefined;

  const closeHandle = () => {
    if (!pendingClose) {
      closed = true;
      pendingClose = (async () => {
        try {
          await activeRead;
        } catch {
          // 忽略取消期间单块读取异常，确保底层描述符一定释放。
        }
        await handle.close();
      })();
    }
    return pendingClose;
  };

  const onAbort = () => {
    void closeHandle();
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  const cleanup = async () => {
    signal?.removeEventListener('abort', onAbort);
    await closeHandle();
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (closed || signal?.aborted) {
        await cleanup();
        controller.error(new Error('媒体流读取已取消'));
        return;
      }
      if (!isStillValid()) {
        await cleanup();
        controller.error(new Error('读取期间作品或素材登记已变更'));
        return;
      }
      const left = remaining();
      if (left <= 0) {
        await cleanup();
        controller.close();
        return;
      }
      const toRead = Math.min(STREAM_CHUNK_BYTES, left);
      const buffer = new Uint8Array(toRead);
      try {
        const readPromise = handle.read(buffer, 0, toRead, offset);
        activeRead = readPromise;
        const { bytesRead } = await readPromise;
        activeRead = undefined;
        if (closed || signal?.aborted) {
          await cleanup();
          return;
        }
        if (!isStillValid()) {
          await cleanup();
          controller.error(new Error('读取期间作品或素材登记已变更'));
          return;
        }
        if (bytesRead <= 0) {
          await cleanup();
          controller.close();
          return;
        }
        offset += bytesRead;
        controller.enqueue(bytesRead === toRead ? buffer : buffer.subarray(0, bytesRead));
        if (remaining() <= 0) {
          await cleanup();
          controller.close();
        }
      } catch (error) {
        activeRead = undefined;
        await cleanup();
        controller.error(error);
      }
    },
    async cancel() {
      await cleanup();
    },
  });
}

/**
 * 构建 `linetest-media://` 只读媒体协议处理器（支持 HTTP Range 206 与 HEAD）。
 * 所有错误响应均不泄露任何本机路径或底层文件系统细节。
 */
export function createMediaProtocolHandler(resolver: MediaProtocolResolver) {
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
      resolved = await resolver(parsed.kind, parsed.assetId);
    } catch {
      return textResponse(403, '拒绝访问该媒体资源');
    }
    if (resolved.status === 'not_found') {
      return textResponse(404, '未找到对应的视频媒体');
    }
    if (resolved.status === 'forbidden') {
      return textResponse(403, '拒绝访问该媒体资源');
    }

    const { handle, mimeType, sizeBytes, isStillValid } = resolved;
    const rangeHeader = request.headers.get('range');
    let range: ParsedByteRange | undefined;
    if (rangeHeader !== null) {
      range = parseByteRange(rangeHeader, sizeBytes);
      if (!range) {
        await handle.close();
        return textResponse(416, '请求的字节区间越界', {
          'Content-Range': `bytes */${sizeBytes}`,
          'Accept-Ranges': 'bytes',
        });
      }
    }

    if (!isStillValid()) {
      await handle.close();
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
    };
    if (range) {
      headers['Content-Range'] = `bytes ${start}-${end}/${sizeBytes}`;
    }
    const status = range ? 206 : 200;

    if (method === 'HEAD' || contentLength === 0) {
      await handle.close();
      return new Response(null, { status, headers });
    }

    const stream = createBoundedFileStream(handle, start, end, isStillValid, request.signal);
    return new Response(stream, { status, headers });
  };
}
