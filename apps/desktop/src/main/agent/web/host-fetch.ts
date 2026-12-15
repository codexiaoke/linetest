import { get, type RequestOptions } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { addAbortSignal } from 'node:stream';
import { awaitWithAbort } from '../../infra/abort.js';
import { htmlToMarkdown } from './html-to-markdown.js';
import { pinnedOptions, publicUrl } from './ssrf-guard.js';
import type { WebTransport } from './types.js';

const MAX_BYTES = 2 * 1024 * 1024;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const TEXT_TYPES = new Set([
  'text/plain',
  'text/markdown',
  'application/json',
  'application/xml',
  'text/xml',
]);
type ResponseStream = Awaited<ReturnType<NonNullable<WebTransport['request']>>>;

function requestPage(options: RequestOptions) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    get(options, resolve).once('error', reject);
  });
}

async function readText(response: ResponseStream, signal: AbortSignal) {
  const tooLarge = new Error('网页超过 2 MiB，已停止读取');
  if (Number(response.headers['content-length']) > MAX_BYTES) throw tooLarge;
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of addAbortSignal(signal, response)) {
    bytes += chunk.length;
    if (bytes > MAX_BYTES) throw tooLarge;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes).toString('utf8');
}

function redirectTarget(location: string | undefined, current: URL) {
  if (!location) throw new Error('缺少网页重定向地址');
  return publicUrl(new URL(location, current).href);
}

async function extractPage(response: ResponseStream, url: URL, signal: AbortSignal) {
  const type = response.headers['content-type']?.split(';')[0]?.trim().toLowerCase() ?? '';
  const html = type === 'text/html' || type === 'application/xhtml+xml';
  if (!html && !TEXT_TYPES.has(type)) throw new Error('仅支持读取文本类网页');
  const encoding = response.headers['content-encoding'];
  if (encoding && encoding !== 'identity') throw new Error('不支持压缩的网页响应');
  const text = await readText(response, signal);
  if (text.includes('\0')) throw new Error('不支持二进制网页内容');
  if (html) return htmlToMarkdown(text, url);
  return { sourceUrl: url.href, title: '', content: text };
}

/** 单次总时限包含 DNS、所有跳转和正文读取。每一跳只持有本次校验的连接参数。 */
export async function fetchHost(target: URL, caller: AbortSignal, transport: WebTransport = {}) {
  const signal = AbortSignal.any([caller, AbortSignal.timeout(15_000)]);
  const request = transport.request ?? requestPage;
  let current = target;
  for (let hops = 0; hops <= 5; hops++) {
    const options = await pinnedOptions(current, signal, transport.resolve);
    signal.throwIfAborted();
    const response = await awaitWithAbort(request(options), signal);
    try {
      const status = response.statusCode ?? 0;
      if (REDIRECTS.has(status)) {
        current = redirectTarget(response.headers.location, current);
        continue;
      }
      if (status < 200 || status >= 300) throw new Error('网页请求失败，HTTP ' + status);
      return await extractPage(response, current, signal);
    } finally {
      // 不能为复用连接而读完跳转、超限或非文本响应。
      response.destroy();
    }
  }
  throw new Error('网页重定向超过 5 次');
}
