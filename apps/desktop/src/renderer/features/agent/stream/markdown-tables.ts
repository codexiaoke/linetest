/** GFM 表格行切分、列对齐与块级解析。 */
import { parseInline, type InlineNode } from './markdown-inline';

export const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;

export interface TableBlockNode {
  type: 'table';
  source: string;
  alignments: readonly ('left' | 'center' | 'right' | null)[];
  header: InlineNode[][];
  rows: InlineNode[][][];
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
    return left ? 'left' : null;
  });
}

export function parseTableBlock(
  lines: readonly string[],
  start: number,
  end: number,
  nextLine: string,
): { nextIndex: number; block: TableBlockNode } {
  const alignments = parseTableAlignments(nextLine);
  const header = splitTableRow(lines[start] ?? '').map((cell) => parseInline(cell));
  const rows: InlineNode[][][] = [];
  let i = start + 2;
  while (i < end) {
    const rowLine = lines[i] ?? '';
    if (!rowLine.trim() || !rowLine.includes('|')) break;
    rows.push(splitTableRow(rowLine).map((cell) => parseInline(cell)));
    i++;
  }
  return {
    nextIndex: i,
    block: { type: 'table', source: lines.slice(start, i).join('\n'), alignments, header, rows },
  };
}
