import type { LookupAddress } from 'node:dns';
import type { IncomingHttpHeaders } from 'node:http';
import type { RequestOptions } from 'node:https';
import type { Readable } from 'node:stream';
import type { BuiltinDirectorToolSchemas, WebResearchConfig } from '@linetest/contracts';
import type { z } from 'zod';
import type { WebRateLimiter } from './rate-limiter.js';

export type SearchInput = z.infer<typeof BuiltinDirectorToolSchemas.web_search.input>;
export type FetchInput = z.infer<typeof BuiltinDirectorToolSchemas.web_fetch.input>;

/** 仅主进程持有，禁止将账号转交网页请求。 */
export interface DeepSeekAccount {
  apiKey: string;
  baseUrl?: string | undefined;
}

/** 在连接前注入解析器、在查验后注入传输，测试仍须经过完整地址校验。 */
export interface WebTransport {
  resolve?: (hostname: string) => Promise<readonly LookupAddress[]>;
  request?: (options: RequestOptions) => Promise<
    Readable & {
      statusCode?: number | undefined;
      headers: IncomingHttpHeaders;
    }
  >;
  fetch?: typeof fetch;
}

/** 每次调用读取当前作品的开关与账号，默认所有作品共用一个限流器。 */
export interface WebResearchOptions {
  getConfig: () => WebResearchConfig;
  getDeepSeekAccount: () => DeepSeekAccount | undefined;
  rateLimiter?: WebRateLimiter;
  transport?: WebTransport;
}
