import type { SpeechDriverKind } from '@linetest/contracts';
import { speechFailureReason } from '../speech-failure.js';
import { readJsonPath, SpeechGatewayError } from './types.js';

const MAX_HTTP_RESPONSE_BYTES = 50 * 1024 * 1024;

async function readFailureCode(
  driver: SpeechDriverKind,
  reader: ReadableStreamDefaultReader<Uint8Array>,
) {
  const bytes = Buffer.allocUnsafe(16 * 1024);
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (length + value.length > bytes.length) return;
    bytes.set(value, length);
    length += value.length;
  }
  try {
    const payload: unknown = JSON.parse(bytes.toString('utf8', 0, length));
    switch (driver) {
      case 'minimax_tts':
        return readJsonPath(payload, 'base_resp.status_code');
      case 'elevenlabs_tts':
        return readJsonPath(payload, 'detail.status');
      case 'google_tts':
        return readJsonPath(payload, 'error.status');
      case 'openai_compat':
        return readJsonPath(payload, 'error.code') ?? readJsonPath(payload, 'error.type');
      default:
        return readJsonPath(payload, 'code');
    }
  } catch {
    return undefined;
  }
}

async function readBoundedBody(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<Buffer> {
  const tooLarge = () => new SpeechGatewayError('语音服务响应不能超过 50 MiB');
  let body = Buffer.alloc(0);
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    signal.throwIfAborted();
    if (done) break;
    const length = bytes + value.byteLength;
    if (length > MAX_HTTP_RESPONSE_BYTES) throw tooLarge();
    // 固定上限也适用于切成大量小块的响应，避免每个块都常驻一个缓冲对象。
    if (length > body.length) {
      const expanded = Buffer.allocUnsafe(
        Math.min(MAX_HTTP_RESPONSE_BYTES, Math.max(64 * 1024, length, body.length * 2)),
      );
      body.copy(expanded, 0, 0, bytes);
      body = expanded;
    }
    body.set(value, bytes);
    bytes = length;
  }
  return body.subarray(0, bytes);
}

/** 整个 HTTP 交换共享一个超时，流式累计解压后的字节数，失败或取消时释放上游响应。 */
export function boundedHttp(
  fetchImpl: typeof fetch,
  timeoutMs: number,
  driver: SpeechDriverKind,
): typeof fetch {
  return async (input, init) => {
    const upstream = new AbortController();
    const signal = init?.signal ? AbortSignal.any([init.signal, upstream.signal]) : upstream.signal;
    const timeout = setTimeout(
      () => upstream.abort(new SpeechGatewayError('语音服务请求超时', 'network')),
      timeoutMs,
    );
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const cancel = () => {
      void reader?.cancel().catch(() => undefined);
    };
    let onAbort: (() => void) | undefined;
    const read = async () => {
      signal.throwIfAborted();
      const response = await fetchImpl(input, { ...init, signal });
      reader = response.body?.getReader();
      if (signal.aborted) cancel();
      signal.throwIfAborted();
      if (!response.ok) {
        // 错误响应只读取小段结构化业务码，过大、非 JSON 或无响应体均按状态码处理。
        const code =
          reader && init?.method === 'POST' ? await readFailureCode(driver, reader) : undefined;
        throw new SpeechGatewayError(
          '语音服务请求失败',
          speechFailureReason(driver, response.status, code),
        );
      }
      if (!reader) {
        return new Response(null, { status: response.status, headers: response.headers });
      }
      if (Number(response.headers.get('content-length')) > MAX_HTTP_RESPONSE_BYTES) {
        throw new SpeechGatewayError('语音服务响应不能超过 50 MiB');
      }
      const body = await readBoundedBody(reader, signal);
      return new Response(body, { status: response.status, headers: response.headers });
    };
    try {
      const abort = new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
      });
      return await Promise.race([read(), abort]);
    } catch (error) {
      upstream.abort(error);
      cancel();
      if (error instanceof SpeechGatewayError || init?.signal?.aborted) throw error;
      // 网络异常可包含带签名的地址和请求头。
      throw new SpeechGatewayError('语音服务连接失败', 'network');
    } finally {
      clearTimeout(timeout);
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  };
}

export interface HttpPostRequest {
  url: URL;
  body: string;
  headers: Record<string, string> | Headers;
  signal?: AbortSignal | undefined;
}

export function postRequest(fetchImpl: typeof fetch, request: HttpPostRequest) {
  const { url, body, headers, signal } = request;
  // 禁止重定向携带第三方 API 密钥。
  return fetchImpl(url, {
    method: 'POST',
    body,
    headers,
    redirect: 'error',
    ...(signal ? { signal } : {}),
  });
}

export interface HttpJsonPostRequest {
  url: URL;
  body: object;
  headers: Record<string, string>;
  signal?: AbortSignal | undefined;
}

export function postJson(fetchImpl: typeof fetch, request: HttpJsonPostRequest) {
  const { url, body, headers, signal } = request;
  return postRequest(fetchImpl, {
    url,
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...headers },
    signal,
  });
}

export function bearer(apiKey: string | undefined): Record<string, string> {
  return apiKey ? { Authorization: 'Bearer ' + apiKey } : {};
}
