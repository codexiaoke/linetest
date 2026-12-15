import { BuiltinDirectorToolSchemas } from '@linetest/contracts';
import { fetchDeepSeek, searchDeepSeek, TemporaryWebError } from './deepseek-web.js';
import { fetchHost } from './host-fetch.js';
import { WebRateLimiter } from './rate-limiter.js';
import { publicUrl } from './ssrf-guard.js';
import type { FetchInput, SearchInput, WebResearchOptions } from './types.js';

const sharedLimiter = new WebRateLimiter();

const MAX_TITLE_CHARS = 200;
const MAX_SNIPPET_CHARS = 500;

function truncateUtf16(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  const end = /[\ud800-\udbff]/u.test(value.charAt(maxChars - 1)) ? maxChars - 1 : maxChars;
  return value.slice(0, end);
}

function cleanText(value: string, multiline = false) {
  // 先做 NFKC 归一化并移除控制/格式字符，防止全角尖括号或软连字符拼接出闭合围栏标签。
  return value
    .normalize('NFKC')
    .replace(/\r\n?/gu, '\n')
    .replace(/[\p{Cc}\p{Cf}]/gu, (char) =>
      multiline && (char === '\n' || char === '\t') ? char : '',
    )
    .replace(/<(?=\s*(?:\/\s*)?web_source)/giu, '&lt;');
}

function fencedPage(
  page: { title: string; sourceUrl: string; content: string },
  url: string,
  maxChars = 16_000,
) {
  const text = cleanText(page.content, true);
  const source = page.sourceUrl.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
  return BuiltinDirectorToolSchemas.web_fetch.output.parse({
    url,
    sourceUrl: page.sourceUrl,
    title: truncateUtf16(cleanText(page.title), MAX_TITLE_CHARS),
    markdown:
      '<web_source url="' +
      source +
      '" trust="untrusted">\n' +
      truncateUtf16(text, maxChars) +
      '\n</web_source>',
    truncated: text.length > maxChars,
  });
}

/** 内置导演的联网入口。工具开关、请求校验和对模型的输出围栏均在此收口。 */
export class WebResearchService {
  private readonly limiter: WebRateLimiter;

  constructor(private readonly options: WebResearchOptions) {
    this.limiter = options.rateLimiter ?? sharedLimiter;
  }

  private checkEnabled(signal: AbortSignal) {
    signal.throwIfAborted();
    if (!this.options.getConfig().enabled)
      throw new Error('联网查资料已在设置中关闭，如需检索外部信息请在「设置 → AI 导演」开启。');
  }

  private account() {
    const account = this.options.getDeepSeekAccount();
    return account?.apiKey.trim() ? account : undefined;
  }

  /** 搜索仅使用已配置的 DeepSeek 账号，绝不把检索词转发给其他服务。 */
  async search(input: SearchInput, signal: AbortSignal) {
    this.checkEnabled(signal);
    const query = BuiltinDirectorToolSchemas.web_search.input.parse(input);
    const account = this.account();
    if (!account)
      throw new Error(
        '请配置 DeepSeek API Key 开启网页搜索，也可直接提供公开 HTTPS 链接由 web_fetch 读取。',
      );
    const results = await this.limiter.run(() => {
      this.checkEnabled(signal);
      return searchDeepSeek({ account, signal, fetch: this.options.transport?.fetch }, query);
    }, signal);
    return BuiltinDirectorToolSchemas.web_search.output.parse({
      provider: 'deepseek',
      results: results.map((row) => ({
        ...row,
        title: truncateUtf16(cleanText(row.title), MAX_TITLE_CHARS),
        snippet: truncateUtf16(cleanText(row.snippet), MAX_SNIPPET_CHARS),
        ...(row.publishedAt ? { publishedAt: truncateUtf16(cleanText(row.publishedAt), 64) } : {}),
      })),
    });
  }

  /** URL 安全拒绝、用户取消和协议错误均不得触发第二条网络路径。 */
  async fetch(input: FetchInput, signal: AbortSignal) {
    this.checkEnabled(signal);
    const { url, maxChars } = BuiltinDirectorToolSchemas.web_fetch.input.parse(input);
    const target = publicUrl(url);
    const account = this.account();
    const transport = this.options.transport;
    if (account) {
      try {
        const page = await this.limiter.run(() => {
          this.checkEnabled(signal);
          return fetchDeepSeek({ account, signal, fetch: transport?.fetch }, target);
        }, signal);
        return fencedPage(page, target.href, maxChars);
      } catch (error) {
        if (!(error instanceof TemporaryWebError)) throw error;
      }
    }
    this.checkEnabled(signal);
    return fencedPage(await fetchHost(target, signal, transport), target.href, maxChars);
  }
}
