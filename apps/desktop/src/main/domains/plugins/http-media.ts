import { extname } from 'node:path';
import { z } from 'zod';
import type { PluginMedia } from '@linetest/plugin-sdk';
import { mediaMime } from '../media/index.js';
import { stringSetting, type FetchImpl, type PluginSettings } from './plugin-ids.js';

export const httpUrl = z.url({ protocol: /^https?$/ }).refine((value) => {
  const url = URL.parse(value);
  return url && !url.username && !url.password;
});

/** 服务地址与凭据分字段保存，禁止把 URL 中的认证信息复制到快照。 */
export function publicBaseUrl(value: string): string | undefined {
  const parsed = httpUrl.safeParse(value);
  if (!parsed.success) return undefined;
  const { search, hash } = new URL(parsed.data);
  return search || hash ? undefined : parsed.data.replace(/\/+$/, '');
}

/** 在线媒体插件（图片生成 / Pexels）共用的密钥与地址校验状态。 */
export interface OnlineMediaSettings {
  apiKey: string;
  baseUrl: string | undefined;
  configured: boolean;
  requireAccess: () => { apiKey: string; baseUrl: string };
}

export function onlineMediaSettings(
  settings: PluginSettings | undefined,
  defaultBaseUrl: string,
): OnlineMediaSettings {
  const apiKey = stringSetting(settings, 'apiKey');
  const baseUrl = publicBaseUrl(stringSetting(settings, 'baseUrl') || defaultBaseUrl);
  return {
    apiKey,
    baseUrl,
    configured: Boolean(apiKey && baseUrl),
    requireAccess() {
      if (!apiKey) throw new Error('请先在设置中配置此插件的 API 密钥');
      if (!baseUrl) throw new Error('插件服务地址须为不含凭据、查询参数及片段的 HTTP(S) URL');
      return { apiKey, baseUrl };
    },
  };
}

export interface OnlineFetchRequest {
  url: string;
  signal: AbortSignal;
  label: string;
  init?: RequestInit;
}

/** 执行在线插件 HTTP 请求；失败时仅暴露状态码，防止服务端回显鉴权信息。 */
export async function fetchOnline(fetchImpl: FetchImpl, request: OnlineFetchRequest) {
  const { url, signal, label, init } = request;
  signal.throwIfAborted();
  const response = await fetchImpl(url, { ...init, signal });
  signal.throwIfAborted();
  // 服务端错误正文可能回显鉴权信息，不经工作台和 ACP 返回。
  if (!response.ok) throw new Error(`${label}失败 (${response.status})`);
  return response;
}

const EXTENSION_BY_MIME = new Map([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/webp', '.webp'],
  ['video/mp4', '.mp4'],
]);

function resolveMediaExtension(
  url: string,
  mime: string | undefined,
  kind: 'image' | 'video',
  fallback: string,
): string | undefined {
  if (mime && mime !== 'application/octet-stream') {
    return mime.startsWith(kind + '/') ? EXTENSION_BY_MIME.get(mime) : undefined;
  }
  const pathExtension = extname(new URL(url).pathname).toLowerCase();
  return mediaMime('media' + pathExtension)?.startsWith(kind + '/') ? pathExtension : fallback;
}

export interface MediaDownloadRequest {
  rawUrl: string;
  signal: AbortSignal;
  kind: 'image' | 'video';
  name: string;
  fallback: string;
  maxBytes?: number;
}

/** 声明长度只能提早拒绝，分块或压缩响应也必须按实际读到的字节数限流。 */
export async function readBoundedMedia(response: Response, maxBytes: number, signal: AbortSignal) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('下载的媒体内容为空');
  const cancel = () => void reader.cancel().catch(() => {});
  signal.addEventListener('abort', cancel, { once: true });
  try {
    if (Number(response.headers.get('content-length')) > maxBytes)
      throw new Error('下载的媒体过大');
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new Error('下载的媒体过大');
      chunks.push(value);
    }
    signal.throwIfAborted();
    return Buffer.concat(chunks, bytes);
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

/** 从无鉴权 CDN 地址下载图片或视频字节，并按内容类型校验支持的扩展名。 */
export async function downloadMedia(
  fetchImpl: FetchImpl,
  request: MediaDownloadRequest,
): Promise<PluginMedia> {
  const { rawUrl, signal, kind, name, fallback } = request;
  const url = httpUrl.parse(rawUrl);
  // CDN 请求没有 API 鉴权头；按支持的扩展名交给素材入库入口。
  const response = await fetchOnline(fetchImpl, { url, signal, label: '媒体下载' });
  const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  const extension = resolveMediaExtension(url, mime, kind, fallback);
  if (!extension) throw new Error('下载的媒体格式不受支持');
  const bytes = request.maxBytes
    ? await readBoundedMedia(response, request.maxBytes, signal)
    : new Uint8Array(await response.arrayBuffer());
  signal.throwIfAborted();
  if (!bytes.length) throw new Error('下载的媒体内容为空');
  return { kind, filename: name + extension, bytes };
}
