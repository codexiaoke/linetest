import {
  ComponentTemplateMetaSchema,
  DirectorBlueprintSchema,
  StyleKitSchema,
  type TemplateCatalogProvider,
} from '@linetest/contracts';
import { z } from 'zod';
import { assertPortableMetadata } from './metadata.js';
import {
  fetchPinnedManifestText,
  parsePublicManifestUrl,
  resolvePinnedHost,
  type RemoteDnsResolve,
} from './remote-ssrf.js';

interface RemoteCatalogOptions {
  id?: string;
  manifestUrl: string;
  fetch?: typeof globalThis.fetch;
  resolve?: RemoteDnsResolve;
  timeoutMs?: number;
  maxBytes?: number;
  warn?: (msg: string) => void;
}

const catalog = z.strictObject({
  components: z.array(z.unknown()),
  styleKits: z.array(z.unknown()),
  blueprints: z.array(z.unknown()),
  updatedAt: z.iso.datetime().optional(),
});

async function readJson(response: Response, limit: number, signal: AbortSignal) {
  if (
    !response.ok ||
    response.redirected ||
    Number(response.headers.get('content-length')) > limit ||
    !response.body
  ) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error('远端模板清单响应无效');
  }
  const reader = response.body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) throw new Error('远端模板清单过大');
      text += decoder.decode(value, { stream: true });
    }
    signal.throwIfAborted();
    return catalog.parse(JSON.parse(text + decoder.decode()));
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

/** 远端只提供静态元数据，不能指定渲染入口、缓存或内置物化身份。宿主须显式装配此来源。 */
export class RemoteJsonTemplateCatalogProvider implements TemplateCatalogProvider {
  readonly id: string;
  readonly source = 'remote';
  private readonly url: URL;
  private readonly warn: (msg: string) => void;
  private readonly fetcher: typeof globalThis.fetch | undefined;
  private readonly resolve: RemoteDnsResolve | undefined;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;

  constructor(options: RemoteCatalogOptions) {
    this.url = parsePublicManifestUrl(options.manifestUrl);
    this.id = options.id ?? 'remote';
    this.warn = options.warn ?? console.warn;
    this.fetcher = options.fetch;
    this.resolve = options.resolve;
    this.timeoutMs = z
      .int()
      .positive()
      .parse(options.timeoutMs ?? 8000);
    this.maxBytes = z
      .int()
      .positive()
      .parse(options.maxBytes ?? 2 * 1024 * 1024);
  }

  private entries<T>(values: unknown[], schema: z.ZodType<T>) {
    const entries: T[] = [];
    for (const value of values) {
      try {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
        if ('thumbnailDataUrl' in value) delete value.thumbnailDataUrl;
        if ('legacySceneTemplateId' in value) delete value.legacySceneTemplateId;
        const entry = schema.parse({ ...value, source: this.source });
        assertPortableMetadata(entry);
        entries.push(entry);
      } catch {
        this.warn('已跳过无效的远端模板');
      }
    }
    return entries;
  }

  private async fetchCatalog(signal: AbortSignal) {
    if (!this.fetcher) {
      const text = await fetchPinnedManifestText({
        url: this.url,
        maxBytes: this.maxBytes,
        signal,
        ...(this.resolve && { resolve: this.resolve }),
      });
      return catalog.parse(JSON.parse(text));
    }
    if (this.resolve) await resolvePinnedHost(this.url, signal, this.resolve);
    // 注入的网络实现也受宿主截止时间约束，不能让一个未响应的来源挂住目录刷新。
    const expired = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    const result = await Promise.race([
      expired,
      this.fetcher(this.url.href, {
        redirect: 'error',
        credentials: 'omit',
        signal,
      }),
    ]);
    return readJson(result, this.maxBytes, signal);
  }

  /** 失败不影响本地目录，告警不回显含查询参数的 URL 或未验证的响应内容。 */
  async listTemplates() {
    try {
      const signal = AbortSignal.timeout(this.timeoutMs);
      const raw = await this.fetchCatalog(signal);
      return {
        components: this.entries(raw.components, ComponentTemplateMetaSchema),
        styleKits: this.entries(raw.styleKits, StyleKitSchema),
        blueprints: this.entries(raw.blueprints, DirectorBlueprintSchema),
      };
    } catch {
      this.warn('无法读取远端模板清单');
      return { components: [], styleKits: [], blueprints: [] };
    }
  }
}
