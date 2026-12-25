/** 面向流式智能体回复的轻量 GFM Markdown 解析器，纯 AST 输出、零 HTML 注入风险。 */
import { parseInline, type InlineNode } from './markdown-inline';
import { parseTableBlock, TABLE_SEP_RE, type TableBlockNode } from './markdown-tables';

export { parseInline, type InlineNode };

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
  | TableBlockNode
  | { type: 'hr' };

const HEADING_RE = /^(#{1,6})\s+(.*?)(?:\s+#+\s*)?$/;
const FENCE_RE = /^(`{3,}|~{3,})\s*([^\s`~]*).*$/;
const HR_RE = /^(?:[-*_]\s*){3,}$/;
const UL_RE = /^(\s*)[-*+]\s+(.*)$/;
const OL_RE = /^(\s*)(\d+)[.)]\s+(.*)$/;
const TASK_RE = /^\[([ xX])\]\s+(.*)$/;

interface BlockHit {
  readonly nextIndex: number;
  readonly block: BlockNode;
}

function isStructuralLine(line: string): boolean {
  const trimmed = line.trim();
  return (
    FENCE_RE.test(trimmed) ||
    HEADING_RE.test(trimmed) ||
    HR_RE.test(trimmed) ||
    trimmed.startsWith('>') ||
    UL_RE.test(line) ||
    OL_RE.test(line)
  );
}

function isBlockStart(lines: readonly string[], index: number): boolean {
  const line = lines[index] ?? '';
  if (!line.trim() || isStructuralLine(line)) return true;
  const next = lines[index + 1];
  return Boolean(next && line.includes('|') && TABLE_SEP_RE.test(next));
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

function skipBlankLines(lines: readonly string[], start: number, end: number): number {
  let peek = start;
  while (peek < end && !(lines[peek] ?? '').trim()) peek++;
  return peek;
}

function parseFenceBlock(
  lines: readonly string[],
  start: number,
  end: number,
  fence: RegExpMatchArray,
): BlockHit {
  const marker = fence[1] ?? '```';
  const language = (fence[2] ?? '').trim();
  const closeRe = new RegExp('^' + marker[0] + '{' + marker.length + ',}\\s*$');
  const codeLines: string[] = [];
  let i = start + 1;
  while (i < end && !closeRe.test((lines[i] ?? '').trim())) codeLines.push(lines[i++] ?? '');
  return {
    nextIndex: i < end ? i + 1 : i,
    block: { type: 'code', language, code: codeLines.join('\n') },
  };
}

function parseQuoteBlock(lines: readonly string[], start: number, end: number): BlockHit {
  const quoteLines: string[] = [];
  let i = start;
  while (i < end && (lines[i] ?? '').trim().startsWith('>')) {
    quoteLines.push((lines[i++] ?? '').replace(/^\s*>\s?/, ''));
  }
  return {
    nextIndex: i,
    block: { type: 'blockquote', blocks: parseBlocks(quoteLines, 0, quoteLines.length) },
  };
}

function collectListItemLines(
  lines: readonly string[],
  start: number,
  end: number,
  baseIndent: number,
) {
  const itemLines: string[] = [];
  let i = start;
  while (i < end) {
    const sub = lines[i] ?? '';
    if (!sub.trim()) {
      const peek = skipBlankLines(lines, i + 1, end);
      if (peek >= end || listIndent(lines[peek] ?? '') <= baseIndent) break;
      itemLines.push('');
      i++;
      continue;
    }
    const subIndent = listIndent(sub);
    if (subIndent > baseIndent) {
      itemLines.push(sub.slice(Math.min(subIndent, baseIndent + 2)));
      i++;
      continue;
    }
    if (isStructuralLine(sub)) break;
    itemLines.push(sub.trim());
    i++;
  }
  return { nextIndex: i, itemLines };
}

function parseListItem(
  lines: readonly string[],
  i: number,
  end: number,
  spec: { ordered: boolean; baseIndent: number },
) {
  const line = lines[i] ?? '';
  const match = spec.ordered ? line.match(OL_RE) : line.match(UL_RE);
  if (!match || listIndent(line) !== spec.baseIndent) return null;
  let firstText = spec.ordered ? (match[3] ?? '') : (match[2] ?? '');
  const task = !spec.ordered ? firstText.match(TASK_RE) : null;
  const checked = task ? task[1]?.toLowerCase() === 'x' : undefined;
  if (task) firstText = task[2] ?? '';
  const cont = collectListItemLines(lines, i + 1, end, spec.baseIndent);
  const blocks = parseBlocks([firstText, ...cont.itemLines], 0, cont.itemLines.length + 1);
  return {
    nextIndex: cont.nextIndex,
    item: checked === undefined ? { blocks } : { checked, blocks },
  };
}

function parseListBlock(
  lines: readonly string[],
  start: number,
  end: number,
  ordered: boolean,
): BlockHit {
  const firstRaw = lines[start] ?? '';
  const baseIndent = listIndent(firstRaw);
  const olStart = ordered ? Number(firstRaw.match(OL_RE)?.[2]) || 1 : 1;
  const items: ListItemNode[] = [];
  let i = start;

  while (i < end) {
    if (!(lines[i] ?? '').trim()) {
      const peek = skipBlankLines(lines, i + 1, end);
      const peekLine = lines[peek] ?? '';
      const sameKind = ordered ? OL_RE.test(peekLine) : UL_RE.test(peekLine);
      if (peek >= end || !sameKind || listIndent(peekLine) !== baseIndent) break;
      i = peek;
      continue;
    }
    const parsed = parseListItem(lines, i, end, { ordered, baseIndent });
    if (!parsed) break;
    items.push(parsed.item);
    i = parsed.nextIndex;
  }
  return { nextIndex: i, block: { type: 'list', ordered, start: olStart, items } };
}

function parseParagraphBlock(lines: readonly string[], start: number, end: number): BlockHit {
  const paraLines: string[] = [lines[start] ?? ''];
  let cursor = start + 1;
  while (cursor < end && !isBlockStart(lines, cursor)) {
    paraLines.push(lines[cursor] ?? '');
    cursor++;
  }
  return {
    nextIndex: cursor,
    block: { type: 'paragraph', children: parseInline(paraLines.join('\n')) },
  };
}

function parseSingleBlock(lines: readonly string[], i: number, end: number): BlockHit {
  const raw = lines[i] ?? '';
  const trimmed = raw.trim();
  const fence = trimmed.match(FENCE_RE);
  if (fence) return parseFenceBlock(lines, i, end, fence);
  if (HR_RE.test(trimmed)) return { nextIndex: i + 1, block: { type: 'hr' } };
  const heading = trimmed.match(HEADING_RE);
  if (heading) {
    const level = Math.min(6, Math.max(1, (heading[1] ?? '#').length)) as 1 | 2 | 3 | 4 | 5 | 6;
    return {
      nextIndex: i + 1,
      block: { type: 'heading', level, children: parseInline(heading[2] ?? '') },
    };
  }
  if (trimmed.startsWith('>')) return parseQuoteBlock(lines, i, end);
  const nextLine = i + 1 < end ? lines[i + 1] : undefined;
  if (nextLine && raw.includes('|') && TABLE_SEP_RE.test(nextLine)) {
    return parseTableBlock(lines, i, end, nextLine);
  }
  if (UL_RE.test(raw) || OL_RE.test(raw)) return parseListBlock(lines, i, end, OL_RE.test(raw));
  return parseParagraphBlock(lines, i, end);
}

function parseBlocks(
  lines: readonly string[],
  start: number,
  end: number,
  starts?: number[],
): BlockNode[] {
  const blocks: BlockNode[] = [];
  let i = start;
  while (i < end) {
    if (!(lines[i] ?? '').trim()) {
      i++;
      continue;
    }
    starts?.push(i);
    const hit = parseSingleBlock(lines, i, end);
    blocks.push(hit.block);
    i = hit.nextIndex;
  }
  return blocks;
}

/** 将 Markdown 文本解析为块级 AST；支持流式未闭合代码块与嵌套列表。 */
export function parseMarkdown(source: string): BlockNode[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  return parseBlocks(lines, 0, lines.length);
}

/** 每条消息独立复用已完成的块。尾行可能补成表格表头、列表或分隔线，所以回看前一块。
 * 只在相同前缀上续写，编辑或切换消息时从头解析，不跨消息缓存正文。 */
export function createMarkdownParser() {
  let previous = '';
  let prefix = '';
  let done: BlockNode[] = [];
  return (source: string) => {
    const text = source.replace(/\r\n?/g, '\n');
    if (!text.startsWith(previous)) {
      prefix = '';
      done = [];
    }
    previous = text;
    const lines = text.slice(prefix.length).split('\n');
    const starts: number[] = [];
    const tail = parseBlocks(lines, 0, lines.length, starts);
    const blocks = done.concat(tail);
    const cutoff = starts.at(-2);
    if (cutoff !== undefined && tail.length > 2) {
      prefix += lines.slice(0, cutoff).join('\n') + '\n';
      done = blocks.slice(0, -2);
    }
    return blocks;
  };
}
