import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import { TICKS_PER_SECOND, type VideoProxyIndex } from '@linetest/contracts';
import { MEDIA_ERROR_HEADER, type MediaProtocolErrorCode } from '../ingest/media-protocol.js';

export function createProtocolTestHarness() {
  const roots: string[] = [];

  function createTempRoot(prefix = 'lt-media-proto-') {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
    roots.push(root);
    return root;
  }

  function cleanup() {
    vi.useRealTimers();
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  }

  return { createTempRoot, cleanup };
}

export function sha(text: string | Uint8Array) {
  return createHash('sha256').update(text).digest('hex');
}

export function writeReadyProxy(
  workDir: string,
  sourceSha256: string,
  proxyBytes: string | Uint8Array,
): { proxyPath: string; indexPath: string; index: VideoProxyIndex } {
  const dir = join(workDir, '.linetest', 'proxies');
  mkdirSync(dir, { recursive: true });
  const stem = sourceSha256.slice(0, 16);
  const proxyPath = join(dir, `${stem}.720p.mp4`);
  const indexPath = join(dir, `${stem}.index.json`);
  const payload =
    typeof proxyBytes === 'string' ? Buffer.from(proxyBytes) : Buffer.from(proxyBytes);
  writeFileSync(proxyPath, payload);
  const index: VideoProxyIndex = {
    version: 2,
    sourceSha256,
    proxySha256: sha(payload),
    proxySizeBytes: payload.byteLength,
    sourceWidthPx: 1920,
    sourceHeightPx: 1080,
    ticksPerSecond: TICKS_PER_SECOND,
    sourceFrameTicks: [900, 2900, 6900],
  };
  writeFileSync(indexPath, JSON.stringify(index));
  return { proxyPath, indexPath, index };
}

/** 在仅接管 setTimeout/clearTimeout 的假时钟下，借助真实 setImmediate 等待底层异步 FS 哈希回调完成。 */
export async function waitWithImmediate(predicate: () => boolean, maxTicks = 500): Promise<void> {
  for (let i = 0; i < maxTicks; i += 1) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

/** 断言非 2xx 媒体协议错误响应返回空正文，并携带统一错误码头、no-store 与 CORS 头，绝不泄露本机路径。 */
export async function expectMediaErrorResponse(
  res: Response,
  expectedStatus: number,
  expectedCode: MediaProtocolErrorCode,
  forbiddenSubstrings: readonly string[] = [],
) {
  expect(res.status).toBe(expectedStatus);
  expect(res.headers.get(MEDIA_ERROR_HEADER)).toBe(expectedCode);
  expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
  expect(res.headers.get('content-length')).toBe('0');
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('access-control-allow-origin')).toBe('*');
  expect(res.headers.get('access-control-expose-headers')).toBe(MEDIA_ERROR_HEADER);
  const bytes = await res.arrayBuffer();
  expect(bytes.byteLength).toBe(0);
  const headerValues = [...res.headers.values()].join('\n');
  for (const forbidden of forbiddenSubstrings) {
    expect(headerValues).not.toContain(forbidden);
  }
}
