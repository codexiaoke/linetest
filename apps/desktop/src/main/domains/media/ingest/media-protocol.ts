import { constants, lstatSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { IdSchema, LINETEST_MEDIA_SCHEME } from '@linetest/contracts';
import type { FileIdentity } from './asset-ingest.js';
import {
  STREAM_FSTAT_INTERVAL_BYTES,
  STREAM_FSTAT_INTERVAL_CHUNKS,
  STREAM_IDLE_TIMEOUT_MS,
  createBoundedFileStream,
  type MediaProtocolHandlerOptions,
} from './bounded-file-stream.js';

export {
  STREAM_FSTAT_INTERVAL_BYTES,
  STREAM_FSTAT_INTERVAL_CHUNKS,
  STREAM_IDLE_TIMEOUT_MS,
  type MediaProtocolHandlerOptions,
};

/** 非 2xx 错误响应携带的 ASCII 错误码响应头名。 */
export const MEDIA_ERROR_HEADER = 'X-Linetest-Media-Error';

/** 媒体协议非 2xx 响应的固定 ASCII 错误码集合。 */
export type MediaProtocolErrorCode =
  | 'method_not_allowed'
  | 'invalid_url'
  | 'not_found'
  | 'forbidden'
  | 'canceled'
  | 'range_not_satisfiable';

/**
 * 协议仅注册在作品窗口专用会话（linetest-workbench）上，不暴露给离屏或外部会话，
 * 返回通配 CORS 头仅用于允许 file:// 或 http://localhost 渲染页读取 <video> 像素而不触发画布污染，不扩大暴露面。
 */
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
} as const;

/**
 * 仅匹配已登记的素材、代理或本机模板预览（guide），
 * 以及可选的单一查询参数 `?g=<1~15 位十进制数字>`（Chromium `<video>` 媒体缓存无视 `Cache-Control: no-store`，
 * 渲染层通过递增加载代数 `g` 绕过旧缓存；协议层仅校验其格式，不向后续解析逻辑透传）。
 */
const MEDIA_URL_PATTERN = new RegExp(
  `^${LINETEST_MEDIA_SCHEME}:\\/\\/(asset|proxy|guide|export)\\/([^/?#\\\\]+)(\\?[^#]*)?$`,
  'i',
);

/** 唯一合法查询串：小写 `g` 加 1～15 位十进制数字，拒绝其余参数、重复 `g`、空值或非数字。 */
const MEDIA_GENERATION_QUERY_PATTERN = /^\?g=\d{1,15}$/;

/** 已解析的自定义媒体协议目标。 */
export interface ParsedMediaProtocolUrl {
  kind: 'asset' | 'proxy' | 'guide' | 'export';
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
  kind: ParsedMediaProtocolUrl['kind'],
  assetId: string,
  signal?: AbortSignal,
) => Promise<MediaStreamResolution>;

/**
 * 构造非 2xx 错误响应：正文严格为空（0 字节），错误原因仅通过 ASCII 响应头上报。
 * 原因：Chromium 实测会把 403/4xx 的非空错误正文当作媒体字节推进 Range 偏移，导致大文件改写后
 * 触发每 ~27ms 一次的 403 请求风暴；返回空正文可阻断偏移推进并促使媒体管线尽快终止。
 */
function errorResponse(
  status: number,
  errorCode: MediaProtocolErrorCode,
  extraHeaders?: Record<string, string>,
) {
  return new Response(null, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': '0',
      'Cache-Control': 'no-store',
      [MEDIA_ERROR_HEADER]: errorCode,
      'Access-Control-Expose-Headers': MEDIA_ERROR_HEADER,
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function decodeSafeAssetId(rawSegment: string): string | undefined {
  // 拒绝百分号编码的路径分隔符与 NUL，防止解码后形成路径片段。
  if (/%2f|%5c|%00/i.test(rawSegment)) return undefined;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawSegment);
  } catch {
    return undefined;
  }
  if (decoded === '.' || decoded === '..' || /[/\\\0]/.test(decoded)) return undefined;
  const parsedId = IdSchema.safeParse(decoded);
  return parsedId.success ? parsedId.data : undefined;
}

/**
 * 严格解析自定义媒体协议地址。
 * 直接在原始 URL 上拒绝多段路径、目录穿越、编码斜杠、片段 `#`、凭据段与非 `g` 查询参数，防止路径注入；
 * 仅放行可选的唯一查询参数 `?g=<1~15 位十进制数字>` 用于绕过 Chromium 无视 `no-store` 的媒体缓存。
 */
export function parseMediaProtocolUrl(rawUrl: string): ParsedMediaProtocolUrl | undefined {
  const match = MEDIA_URL_PATTERN.exec(rawUrl);
  if (!match) return undefined;
  const rawKind = match[1]?.toLowerCase();
  const rawSegment = match[2];
  const rawQuery = match[3];
  if (
    (rawKind !== 'asset' && rawKind !== 'proxy' && rawKind !== 'guide' && rawKind !== 'export') ||
    !rawSegment
  )
    return undefined;
  if (rawQuery !== undefined && !MEDIA_GENERATION_QUERY_PATTERN.test(rawQuery)) return undefined;
  const assetId = decodeSafeAssetId(rawSegment);
  return assetId ? { kind: rawKind, assetId } : undefined;
}

function parseSuffixByteRange(endText: string, sizeBytes: number): ByteRangeParseResult {
  const size = BigInt(sizeBytes);
  const suffix = BigInt(endText);
  if (suffix === 0n || size === 0n) return { kind: 'unsatisfiable' };
  const start = suffix >= size ? 0 : Number(size - suffix);
  return { kind: 'range', start, end: sizeBytes - 1 };
}

function parseForwardByteRange(
  startText: string,
  endText: string,
  sizeBytes: number,
): ByteRangeParseResult {
  const size = BigInt(sizeBytes);
  const startBig = BigInt(startText);
  if (!endText) {
    if (startBig >= size) return { kind: 'unsatisfiable' };
    return { kind: 'range', start: Number(startBig), end: sizeBytes - 1 };
  }
  const endBig = BigInt(endText);
  // RFC 9110：last-pos 小于 first-pos 属于语法非法 Range，应忽略并返回 200 全量。
  if (endBig < startBig) return { kind: 'ignore' };
  if (startBig >= size) return { kind: 'unsatisfiable' };
  const end = endBig >= size ? sizeBytes - 1 : Number(endBig);
  return { kind: 'range', start: Number(startBig), end };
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
  return startText
    ? parseForwardByteRange(startText, endText, sizeBytes)
    : parseSuffixByteRange(endText, sizeBytes);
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

async function resolveMediaHandle(
  resolver: MediaProtocolResolver,
  parsed: ParsedMediaProtocolUrl,
  signal: AbortSignal | undefined,
): Promise<Extract<MediaStreamResolution, { status: 'ok' }> | Response> {
  let resolved: MediaStreamResolution;
  try {
    resolved = await resolver(parsed.kind, parsed.assetId, signal);
  } catch {
    return errorResponse(403, signal?.aborted ? 'canceled' : 'forbidden');
  }
  if (resolved.status === 'not_found') return errorResponse(404, 'not_found');
  if (resolved.status === 'forbidden') {
    return errorResponse(403, signal?.aborted ? 'canceled' : 'forbidden');
  }
  return resolved;
}

function buildMediaHeaders(
  mimeType: string,
  sizeBytes: number,
  range: ParsedByteRange | undefined,
): {
  start: number;
  end: number;
  contentLength: number;
  status: number;
  headers: Record<string, string>;
} {
  const start = range?.start ?? 0;
  const end = range?.end ?? Math.max(0, sizeBytes - 1);
  const contentLength = sizeBytes === 0 ? 0 : end - start + 1;
  const headers: Record<string, string> = {
    'Content-Type': mimeType,
    // 顺序解码器需要读取实际 Range 边界以限制预读，仍由同一作品会话逐次校验素材。
    'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges',
    'Content-Length': String(contentLength),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    ...CORS_HEADERS,
    ...(range && { 'Content-Range': `bytes ${start}-${end}/${sizeBytes}` }),
  };
  return { start, end, contentLength, status: range ? 206 : 200, headers };
}

async function buildMediaResponse(
  request: Request,
  method: string,
  resolved: Extract<MediaStreamResolution, { status: 'ok' }>,
  streamOptions: Required<MediaProtocolHandlerOptions>,
): Promise<Response> {
  const { handle, mimeType, sizeBytes, isStillValid, verifyFileUnchanged } = resolved;
  if (request.signal?.aborted) {
    await handle.close().catch(() => {});
    return errorResponse(403, 'canceled');
  }
  const rangeHeader = request.headers.get('range');
  const parsedRange = rangeHeader !== null ? parseByteRange(rangeHeader, sizeBytes) : undefined;
  if (parsedRange?.kind === 'unsatisfiable') {
    await handle.close().catch(() => {});
    return errorResponse(416, 'range_not_satisfiable', {
      'Content-Range': `bytes */${sizeBytes}`,
      'Accept-Ranges': 'bytes',
    });
  }
  if (!isStillValid()) {
    await handle.close().catch(() => {});
    return errorResponse(403, 'forbidden');
  }
  const range =
    parsedRange?.kind === 'range' ? { start: parsedRange.start, end: parsedRange.end } : undefined;
  const { start, end, contentLength, status, headers } = buildMediaHeaders(
    mimeType,
    sizeBytes,
    range,
  );
  if (method === 'HEAD' || contentLength === 0) {
    await handle.close().catch(() => {});
    return new Response(null, { status, headers });
  }
  const stream = createBoundedFileStream({
    handle,
    start,
    end,
    isStillValid,
    verifyFileUnchanged,
    signal: request.signal,
    options: streamOptions,
  });
  return new Response(stream, { status, headers });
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
      return errorResponse(405, 'method_not_allowed', { Allow: 'GET, HEAD' });
    }
    const parsed = parseMediaProtocolUrl(request.url);
    if (!parsed) return errorResponse(404, 'invalid_url');
    const resolved = await resolveMediaHandle(resolver, parsed, request.signal);
    if (resolved instanceof Response) return resolved;
    return buildMediaResponse(request, method, resolved, streamOptions);
  };
}
