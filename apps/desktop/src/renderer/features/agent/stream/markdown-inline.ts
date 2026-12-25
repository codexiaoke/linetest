import { barePath, linkDestination, localPath } from '../message/links';
/** 行内 Markdown AST 类型与扫描器（行内代码、加粗、斜体、删除线、安全链接、自动链接与本机路径芯片）。 */

export type InlineNode =
  | { type: 'text'; text: string }
  | { type: 'code'; code: string }
  | { type: 'path'; path: string; label?: string; image?: boolean }
  | { type: 'strong'; children: InlineNode[] }
  | { type: 'em'; children: InlineNode[] }
  | { type: 'del'; children: InlineNode[] }
  | { type: 'link'; href: string; children: InlineNode[] }
  | { type: 'br' };

const SAFE_HREF = /^(?:https?:\/\/|mailto:)/i;
const AUTO_URL_RE =
  /^https?:\/\/[^\s<>()，。；！？、（）【】「」]*[^\s<>()，。；！？、（）【】「」.,;:!?"']/i;
const ESCAPE_CHAR_RE = /[\\`*_{}[\]()#+\-.!~|]/;

interface ScanHit {
  readonly nextIndex: number;
  readonly nodes: readonly InlineNode[];
}

function findMatchingPair(
  text: string,
  openIndex: number,
  openCh: string,
  closeCh: string,
): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i++) {
    if (text[i] === '\\') {
      i++;
      continue;
    }
    if (text[i] === openCh) depth++;
    else if (text[i] === closeCh) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function scanCodeSpan(text: string, i: number): ScanHit | null {
  let ticks = 1;
  while (text[i + ticks] === '`') ticks++;
  const delim = '`'.repeat(ticks);
  const close = text.indexOf(delim, i + ticks);
  if (close === -1) return null;
  let code = text.slice(i + ticks, close);
  if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim()) {
    code = code.slice(1, -1);
  }
  return { nextIndex: close + ticks, nodes: [{ type: 'code', code }] };
}

function scanMarkdownLink(text: string, i: number): ScanHit | null {
  const closeBracket = findMatchingPair(text, i, '[', ']');
  if (closeBracket === -1 || text[closeBracket + 1] !== '(') return null;
  const endAngle = text[closeBracket + 2] === '<' ? text.indexOf('>)', closeBracket + 3) : -1;
  const closeParen =
    endAngle >= 0 ? endAngle + 1 : findMatchingPair(text, closeBracket + 1, '(', ')');
  if (closeParen === -1) return null;
  const label = text.slice(i + 1, closeBracket);
  const href = linkDestination(text.slice(closeBracket + 2, closeParen));
  const image = text[i - 1] === '!';
  const nextIndex = closeParen + 1;
  const path = localPath(href);
  if (path) return { nextIndex, nodes: [{ type: 'path', path, label, image }] };
  if (!SAFE_HREF.test(href)) {
    return {
      nextIndex,
      nodes: [{ type: 'text', text: label || (image ? '图片不可用' : '链接不可用') }],
    };
  }
  const children: InlineNode[] = [{ type: 'text', text: label || href }];
  return {
    nextIndex,
    nodes: [{ type: 'link', href, children: image || !label ? children : parseInline(label) }],
  };
}

function scanStrong(text: string, i: number): ScanHit | null {
  const ch = text[i] ?? '';
  if ((ch !== '*' && ch !== '_') || text[i + 1] !== ch) return null;
  const close = text.indexOf(ch + ch, i + 2);
  if (close <= i + 2 || text[i + 2] === ' ') return null;
  return {
    nextIndex: close + 2,
    nodes: [{ type: 'strong', children: parseInline(text.slice(i + 2, close)) }],
  };
}

function scanDelimited(text: string, i: number): ScanHit | null {
  const strong = scanStrong(text, i);
  if (strong) return strong;
  const ch = text[i] ?? '';
  if (ch === '~' && text[i + 1] === '~') {
    const close = text.indexOf('~~', i + 2);
    if (close > i + 2) {
      return {
        nextIndex: close + 2,
        nodes: [{ type: 'del', children: parseInline(text.slice(i + 2, close)) }],
      };
    }
  }
  // 斜体 *...*（避免把下划线变量名误判为斜体）
  if (ch === '*' && text[i + 1] !== '*' && text[i + 1] !== ' ') {
    const close = text.indexOf('*', i + 1);
    if (close > i + 1 && text[close - 1] !== ' ') {
      return {
        nextIndex: close + 1,
        nodes: [{ type: 'em', children: parseInline(text.slice(i + 1, close)) }],
      };
    }
  }
  return null;
}

function scanAutoToken(text: string, i: number): ScanHit | null {
  const ch = text[i] ?? '';
  const prev = text[i - 1] ?? '';
  if (/[hH]/.test(ch) && (i === 0 || /[\s(（【：]/.test(prev))) {
    const urlMatch = text.slice(i).match(AUTO_URL_RE);
    if (urlMatch) {
      const href = urlMatch[0];
      return {
        nextIndex: i + href.length,
        nodes: [{ type: 'link', href, children: [{ type: 'text', text: href }] }],
      };
    }
  }
  if (i === 0 || /[\s(（【:：]/.test(prev)) {
    const path = barePath(text.slice(i));
    if (path)
      return {
        nextIndex: i + path.length,
        nodes: [{ type: 'path', path: /^file:/i.test(path) ? (localPath(path) ?? path) : path }],
      };
  }
  return null;
}

function scanInlineToken(text: string, i: number): ScanHit | null {
  const ch = text[i] ?? '';
  if (ch === '\n') return { nextIndex: i + 1, nodes: [{ type: 'br' }] };
  if (ch === '`') return scanCodeSpan(text, i);
  if (ch === '!' && text[i + 1] === '[') return scanMarkdownLink(text, i + 1);
  if (ch === '[') return scanMarkdownLink(text, i);
  if (ch === '*' || ch === '_' || ch === '~') return scanDelimited(text, i);
  return scanAutoToken(text, i);
}

/** 行内语法解析：行内代码、加粗、斜体、删除线、安全链接、自动链接与本机文件路径芯片。 */
export function parseInline(text: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let buf = '';
  let i = 0;

  const flush = () => {
    if (!buf) return;
    nodes.push({ type: 'text', text: buf });
    buf = '';
  };

  while (i < text.length) {
    const ch = text[i] ?? '';
    if (ch === '\\' && i + 1 < text.length && ESCAPE_CHAR_RE.test(text[i + 1] ?? '')) {
      buf += text[i + 1];
      i += 2;
      continue;
    }
    const hit = scanInlineToken(text, i);
    if (hit) {
      flush();
      nodes.push(...hit.nodes);
      i = hit.nextIndex;
      continue;
    }
    buf += ch;
    i++;
  }

  flush();
  return nodes;
}
