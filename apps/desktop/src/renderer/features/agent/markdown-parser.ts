/** 面向流式智能体回复的轻量 GFM Markdown 解析器，纯 AST 输出、零 HTML 注入风险。 */

export type InlineNode =
  | { type: 'text'; text: string }
  | { type: 'code'; code: string }
  | { type: 'path'; path: string }
  | { type: 'strong'; children: InlineNode[] }
  | { type: 'em'; children: InlineNode[] }
  | { type: 'del'; children: InlineNode[] }
  | { type: 'link'; href: string; children: InlineNode[] }
  | { type: 'br' };

export interface ListItemNode {
  checked?: boolean;
  blocks: BlockNode[];
}

export type BlockNode =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; children: InlineNode[] }
  | { type: 'paragraph'; children: InlineNode[] }
  | { type: 'code'; language: string; code: string }
  | { type: 'blockquote'; blocks: BlockNode[] }
  | { type: 'list'; ordered: boolean; start: number; items: ListItemNode[] }
  | {
      type: 'table';
      alignments: readonly ('left' | 'center' | 'right' | null)[];
      header: InlineNode[][];
      rows: InlineNode[][][];
    }
  | { type: 'hr' };

const SAFE_HREF = /^(?:https?:\/\/|mailto:)/i;
const HEADING_RE = /^(#{1,6})\s+(.*?)(?:\s+#+\s*)?$/;
const FENCE_RE = /^(`{3,}|~{3,})\s*([^\s`~]*).*$/;
const HR_RE = /^(?:[-*_]\s*){3,}$/;
const UL_RE = /^(\s*)[-*+]\s+(.*)$/;
const OL_RE = /^(\s*)(\d+)[.)]\s+(.*)$/;
const TASK_RE = /^\[([ xX])\]\s+(.*)$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;

// 识别独立的本机绝对路径（例如 /Users/.../SKILL.md），按等宽路径芯片呈现以方便扫读。
const FILE_PATH_RE = /^\/(?:[\w.@-]+\/)+[\w.@-]+(?::\d+(?:-\d+)?)?/;
const AUTO_URL_RE = /^https?:\/\/[^\s<>()]+[^\s<>().,;:!?"']/;

function isBlockStart(lines: readonly string[], index: number): boolean {
  const line = lines[index] ?? '';
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (
    FENCE_RE.test(trimmed) ||
    HEADING_RE.test(trimmed) ||
    HR_RE.test(trimmed) ||
    trimmed.startsWith('>') ||
    UL_RE.test(line) ||
    OL_RE.test(line)
  ) {
    return true;
  }
  const next = lines[index + 1];
  return Boolean(next && line.includes('|') && TABLE_SEP_RE.test(next));
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let current = '';
  let inCode = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? '';
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i++;
      continue;
    }
    if (ch === '`') inCode = !inCode;
    if (ch === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseTableAlignments(line: string): ('left' | 'center' | 'right' | null)[] {
  return splitTableRow(line).map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return null;
  });
}

function listIndent(line: string): number {
  let width = 0;
  for (const ch of line) {
    if (ch === ' ') width += 1;
    else if (ch === '\t') width += 2;
    else break;
  }
  return width;
}

/** 将 Markdown 文本解析为块级 AST；支持流式未闭合代码块与嵌套列表。 */
export function parseMarkdown(source: string): BlockNode[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  return parseBlocks(lines, 0, lines.length);
}

function parseBlocks(lines: readonly string[], start: number, end: number): BlockNode[] {
  const blocks: BlockNode[] = [];
  let i = start;

  while (i < end) {
    const raw = lines[i] ?? '';
    const trimmed = raw.trim();
    if (!trimmed) {
      i++;
      continue;
    }

    // 围栏代码块（兼容流式尚未闭合的情况）
    const fence = trimmed.match(FENCE_RE);
    if (fence) {
      const marker = fence[1] ?? '```';
      const language = (fence[2] ?? '').trim();
      const closeRe = new RegExp('^' + marker[0] + '{' + marker.length + ',}\\s*$');
      const codeLines: string[] = [];
      i++;
      while (i < end && !closeRe.test((lines[i] ?? '').trim())) {
        codeLines.push(lines[i] ?? '');
        i++;
      }
      if (i < end) i++;
      blocks.push({ type: 'code', language, code: codeLines.join('\n') });
      continue;
    }

    // 分隔线
    if (HR_RE.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // 标题
    const heading = trimmed.match(HEADING_RE);
    if (heading) {
      const hashes = heading[1] ?? '#';
      const level = Math.min(6, Math.max(1, hashes.length)) as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ type: 'heading', level, children: parseInline(heading[2] ?? '') });
      i++;
      continue;
    }

    // 引用块
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < end) {
        const cur = lines[i] ?? '';
        const t = cur.trim();
        if (t.startsWith('>')) {
          quoteLines.push(cur.replace(/^\s*>\s?/, ''));
          i++;
        } else if (!t) {
          break;
        } else {
          break;
        }
      }
      blocks.push({ type: 'blockquote', blocks: parseBlocks(quoteLines, 0, quoteLines.length) });
      continue;
    }

    // GFM 表格
    const nextLine = i + 1 < end ? lines[i + 1] : undefined;
    if (nextLine && raw.includes('|') && TABLE_SEP_RE.test(nextLine)) {
      const alignments = parseTableAlignments(nextLine);
      const header = splitTableRow(raw).map((cell) => parseInline(cell));
      const rows: InlineNode[][][] = [];
      i += 2;
      while (i < end) {
        const rowLine = lines[i] ?? '';
        if (!rowLine.trim() || !rowLine.includes('|')) break;
        rows.push(splitTableRow(rowLine).map((cell) => parseInline(cell)));
        i++;
      }
      blocks.push({ type: 'table', alignments, header, rows });
      continue;
    }

    // 有序/无序列表（支持缩进子列表与多行续写）
    const ulMatch = raw.match(UL_RE);
    const olMatch = raw.match(OL_RE);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const baseIndent = listIndent(raw);
      const startNum = olMatch ? Number(olMatch[2]) || 1 : 1;
      const items: ListItemNode[] = [];

      while (i < end) {
        const line = lines[i] ?? '';
        if (!line.trim()) {
          // 空行后若是同级列表项则继续，否则结束列表
          let peek = i + 1;
          while (peek < end && !(lines[peek] ?? '').trim()) peek++;
          const peekLine = lines[peek] ?? '';
          const sameKind = ordered ? OL_RE.test(peekLine) : UL_RE.test(peekLine);
          if (peek < end && sameKind && listIndent(peekLine) === baseIndent) {
            i = peek;
            continue;
          }
          break;
        }
        const curIndent = listIndent(line);
        const match = ordered ? line.match(OL_RE) : line.match(UL_RE);
        if (!match || curIndent !== baseIndent) break;

        let firstText = ordered ? (match[3] ?? '') : (match[2] ?? '');
        let checked: boolean | undefined;
        if (!ordered) {
          const task = firstText.match(TASK_RE);
          if (task) {
            checked = task[1]?.toLowerCase() === 'x';
            firstText = task[2] ?? '';
          }
        }

        const itemLines: string[] = [firstText];
        i++;
        while (i < end) {
          const sub = lines[i] ?? '';
          if (!sub.trim()) {
            let peek = i + 1;
            while (peek < end && !(lines[peek] ?? '').trim()) peek++;
            const peekLine = lines[peek] ?? '';
            if (peek < end && listIndent(peekLine) > baseIndent) {
              itemLines.push('');
              i++;
              continue;
            }
            break;
          }
          const subIndent = listIndent(sub);
          if (subIndent > baseIndent) {
            const strip = Math.min(subIndent, baseIndent + 2);
            itemLines.push(sub.slice(strip));
            i++;
            continue;
          }
          if (
            UL_RE.test(sub) ||
            OL_RE.test(sub) ||
            HEADING_RE.test(sub.trim()) ||
            FENCE_RE.test(sub.trim()) ||
            HR_RE.test(sub.trim()) ||
            sub.trim().startsWith('>')
          ) {
            break;
          }
          itemLines.push(sub.trim());
          i++;
        }

        const itemBlocks = parseBlocks(itemLines, 0, itemLines.length);
        items.push(
          checked === undefined ? { blocks: itemBlocks } : { checked, blocks: itemBlocks },
        );
      }

      blocks.push({ type: 'list', ordered, start: startNum, items });
      continue;
    }

    // 普通段落
    const paraLines: string[] = [raw];
    i++;
    while (i < end && !isBlockStart(lines, i)) {
      paraLines.push(lines[i] ?? '');
      i++;
    }
    blocks.push({ type: 'paragraph', children: parseInline(paraLines.join('\n')) });
  }

  return blocks;
}

/** 行内语法解析：行内代码、加粗、斜体、删除线、安全链接、自动链接与本机文件路径芯片。 */
export function parseInline(text: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let buf = '';
  let i = 0;

  const flush = () => {
    if (buf) {
      nodes.push({ type: 'text', text: buf });
      buf = '';
    }
  };

  while (i < text.length) {
    const ch = text[i] ?? '';

    // 换行
    if (ch === '\n') {
      flush();
      nodes.push({ type: 'br' });
      i++;
      continue;
    }

    // 反斜杠转义
    if (ch === '\\' && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!~|]/.test(text[i + 1] ?? '')) {
      buf += text[i + 1];
      i += 2;
      continue;
    }

    // 行内代码（支持多反引号）
    if (ch === '`') {
      let ticks = 1;
      while (text[i + ticks] === '`') ticks++;
      const delim = '`'.repeat(ticks);
      const close = text.indexOf(delim, i + ticks);
      if (close !== -1) {
        flush();
        let code = text.slice(i + ticks, close);
        if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim()) {
          code = code.slice(1, -1);
        }
        nodes.push({ type: 'code', code });
        i = close + ticks;
        continue;
      }
    }

    // Markdown 链接 [label](href)
    if (ch === '[') {
      const closeBracket = findMatchingBracket(text, i);
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        const closeParen = findMatchingParen(text, closeBracket + 1);
        if (closeParen !== -1) {
          const label = text.slice(i + 1, closeBracket);
          const rawHref = text.slice(closeBracket + 2, closeParen).trim();
          const href = rawHref.split(/\s+/)[0] ?? '';
          flush();
          if (SAFE_HREF.test(href)) {
            nodes.push({ type: 'link', href, children: parseInline(label) });
          } else {
            nodes.push(...parseInline(label));
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // 加粗 **...** 或 __...__
    if ((ch === '*' && text[i + 1] === '*') || (ch === '_' && text[i + 1] === '_')) {
      const delim = ch + ch;
      const close = text.indexOf(delim, i + 2);
      if (close > i + 2 && text[i + 2] !== ' ') {
        flush();
        nodes.push({ type: 'strong', children: parseInline(text.slice(i + 2, close)) });
        i = close + 2;
        continue;
      }
    }

    // 删除线 ~~...~~
    if (ch === '~' && text[i + 1] === '~') {
      const close = text.indexOf('~~', i + 2);
      if (close > i + 2) {
        flush();
        nodes.push({ type: 'del', children: parseInline(text.slice(i + 2, close)) });
        i = close + 2;
        continue;
      }
    }

    // 斜体 *...*（避免把下划线变量名误判为斜体）
    if (ch === '*' && text[i + 1] !== '*' && text[i + 1] !== ' ') {
      const close = text.indexOf('*', i + 1);
      if (close > i + 1 && text[close - 1] !== ' ') {
        flush();
        nodes.push({ type: 'em', children: parseInline(text.slice(i + 1, close)) });
        i = close + 1;
        continue;
      }
    }

    // 自动 URL
    if (ch === 'h' && (i === 0 || /[\s(（【]/.test(text[i - 1] ?? ''))) {
      const urlMatch = text.slice(i).match(AUTO_URL_RE);
      if (urlMatch) {
        const href = urlMatch[0];
        flush();
        nodes.push({ type: 'link', href, children: [{ type: 'text', text: href }] });
        i += href.length;
        continue;
      }
    }

    // 独立本机绝对路径芯片
    if (ch === '/' && (i === 0 || /[\s(（【:：]/.test(text[i - 1] ?? ''))) {
      const pathMatch = text.slice(i).match(FILE_PATH_RE);
      if (pathMatch) {
        flush();
        nodes.push({ type: 'path', path: pathMatch[0] });
        i += pathMatch[0].length;
        continue;
      }
    }

    buf += ch;
    i++;
  }

  flush();
  return nodes;
}

function findMatchingBracket(text: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i++) {
    if (text[i] === '\\') {
      i++;
      continue;
    }
    if (text[i] === '[') depth++;
    else if (text[i] === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findMatchingParen(text: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i++) {
    if (text[i] === '\\') {
      i++;
      continue;
    }
    if (text[i] === '(') depth++;
    else if (text[i] === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}
