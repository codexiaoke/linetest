import { SafeExternalUrlSchema, SafeHttpsUrlSchema } from '@linetest/contracts';

const ENTITIES = new Map(
  Object.entries({
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    copy: '©',
    reg: '®',
    hellip: '…',
    mdash: '—',
    ndash: '–',
    ldquo: '“',
    rdquo: '”',
    lsquo: '‘',
    rsquo: '’',
    middot: '·',
    bull: '•',
  }),
);

function decode(value: string) {
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/giu, (raw: string, name: string) => {
    if (!name.startsWith('#')) return ENTITIES.get(name.toLowerCase()) ?? raw;
    const point = Number(name.slice(1).replace(/^x/iu, '0x'));
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
      ? String.fromCodePoint(point)
      : '�';
  });
}

function attr(tag: string, name: string) {
  const attributes = /\s([^\s=<>/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gu;
  for (const [, key, double, single, bare] of tag.matchAll(attributes)) {
    if (key?.toLowerCase() === name) return decode(double ?? single ?? bare ?? '');
  }
  return '';
}

const HIDDEN = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'iframe',
  'svg',
  'nav',
  'footer',
]);
const BLOCKS = new Set([
  'p',
  'div',
  'section',
  'article',
  'main',
  'header',
  'ul',
  'ol',
  'table',
  'tr',
]);
const FENCE = '```';

class Markdown {
  private readonly parts: string[] = [];
  private pre = false;
  private link = '';
  private size = 0;

  constructor(private readonly base: URL) {}

  private append(value: string) {
    this.parts.push(value);
    this.size += value.length;
  }

  text(value: string) {
    const text = decode(value);
    if (this.pre) this.append(text);
    else this.append(text.replace(/\s+/gu, ' '));
  }

  private anchor(tag: string, close: boolean) {
    if (close) {
      if (this.link) this.append('](' + this.link + ')');
      this.link = '';
      return;
    }
    // 避免短相对链接反复展开为极长的绝对地址。
    if (this.size > 80_000) return;
    const href = attr(tag, 'href');
    const url = href && URL.parse(href, this.base.href);
    if (
      !url ||
      !/^https?:$/u.test(url.protocol) ||
      !SafeExternalUrlSchema.safeParse(url.href).success
    )
      return;
    this.link = url.href.replaceAll(')', '%29').replaceAll('(', '%28');
    this.append('[');
  }

  mark(name: string, tag: string, close: boolean) {
    if (name === 'pre') {
      this.pre = !close;
      return this.append(close ? '\n' + FENCE + '\n\n' : '\n\n' + FENCE + '\n');
    }
    if (this.pre) return;
    if (name === 'a') return this.anchor(tag, close);
    if (name === 'code') return this.append('`');
    if (name === 'br') return this.append('\n');
    if (name === 'li') return this.append(close ? '\n' : '\n- ');
    if (name === 'blockquote') return this.append(close ? '\n\n' : '\n\n> ');
    if (/^h[1-6]$/u.test(name))
      return this.append(close ? '\n\n' : '\n\n' + '#'.repeat(Number(name[1])) + ' ');
    if (BLOCKS.has(name)) this.append('\n\n');
  }

  content() {
    return this.parts
      .join('')
      .replace(/\n +(?=\n)/gu, '\n')
      .replace(/\n{3,}/gu, '\n\n')
      .replace(/\n\n- /gu, '\n- ')
      .trim();
  }
}

function canonical(tag: string, base: URL) {
  if (!attr(tag, 'rel').toLowerCase().split(/\s+/u).includes('canonical')) return;
  const link = URL.parse(attr(tag, 'href'), base.href);
  // 仅采纳同源声明，跨域或嵌入凭据的标签不能替换已校验的真实出处。
  if (!link || link.origin !== base.origin || !SafeHttpsUrlSchema.safeParse(link.href).success)
    return;
  link.hash = '';
  return link.href;
}

function skipHidden(stack: string[], name: string | undefined, close: boolean, tag: string) {
  if (!stack.length && !(name && HIDDEN.has(name))) return false;
  const current = stack.at(-1);
  // 脚本、样式和内联框架中的标签只是原始文本，不能让它们改变隐藏区块的嵌套。
  if (close && name === current) stack.pop();
  else if (current === 'script' || current === 'style' || current === 'iframe') return true;
  else if (!close && name && HIDDEN.has(name) && !tag.endsWith('/>')) stack.push(name);
  return true;
}

function* visibleTokens(html: string) {
  const hidden: string[] = [];
  const tokens = /<!--[\s\S]*?(?:-->|$)|<[^<>]*>|[^<]+|</gu;
  for (const [token] of html.matchAll(tokens)) {
    if (token.startsWith('<!--')) continue;
    const match = /^<(\/?)([\w:-]+)/u.exec(token);
    const name = match?.[2]?.toLowerCase();
    const close = match?.[1] === '/';
    if (!skipHidden(hidden, name, close, token)) yield { token, name, close };
  }
}

/** 只提取可读文本和少量结构，绝不执行脚本、加载子资源或跟随页面声明的基址。 */
export function htmlToMarkdown(html: string, url: URL) {
  const body = new Markdown(url);
  let sourceUrl = url.href;
  let title = '';
  let inTitle = false;
  let inHead = false;
  for (const { token, name, close } of visibleTokens(html)) {
    if (name === 'title') inTitle = !close;
    else if (name === 'head') inHead = !close;
    else if (name === 'link') sourceUrl = canonical(token, url) ?? sourceUrl;
    else if (name === 'body') inHead = false;
    else if (name) body.mark(name, token, close);
    else if (inTitle) title += decode(token);
    else if (!inHead && !token.startsWith('<!')) body.text(token);
  }
  return { sourceUrl, title: title.replace(/\s+/gu, ' ').trim(), content: body.content() };
}
