/**
 * 原理模板的数学上下标解析与确定性中英文禁则折行纯函数模块。
 * 与 `PRINCIPLE_SHARED_PRELUDE` 中的 `__pParseMath` / `__pWrapTextLines` 逐规则同构。
 */

import {
  PRINCIPLE_WRAP_NO_END_CHARS,
  PRINCIPLE_WRAP_NO_START_CHARS,
  type MathRun,
} from './principle-types.js';

interface WrapToken {
  readonly kind: 'space' | 'atom' | 'char';
  readonly text: string;
}

function readMathGroup(src: string, pos: number): [string, number] {
  if (pos >= src.length) return ['', pos];
  if (src[pos] === '{') {
    let depth = 1;
    let i = pos + 1;
    while (i < src.length && depth > 0) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') depth--;
      i++;
    }
    return depth === 0 ? [src.slice(pos + 1, i - 1), i] : [src.slice(pos + 1), src.length];
  }
  const ch = Array.from(src.slice(pos))[0] ?? '';
  return [ch, pos + ch.length];
}

function consumeScriptRuns(
  source: string,
  startPos: number,
): { readonly run: MathRun; readonly nextPos: number } {
  let i = startPos;
  let sup: string | undefined;
  let sub: string | undefined;
  while (i < source.length && (source[i] === '^' || source[i] === '_')) {
    const marker = source[i];
    const [val, nextPos] = readMathGroup(source, i + 1);
    if (marker === '^') sup = sup ? sup + val : val;
    else sub = sub ? sub + val : val;
    i = nextPos;
  }
  return {
    run: {
      kind: 'script',
      ...(sup !== undefined ? { sup } : {}),
      ...(sub !== undefined ? { sub } : {}),
    },
    nextPos: i,
  };
}

/**
 * 解析公式中的简单上下标标记（支持 `x^2`、`x_i`、`α^{k+1}`、`p_{target}` 及同一底数的 `x_i^2`）。
 * 遇到未闭合花括号时按字面文本容错处理，永不抛异常。
 */
export function parseMathRuns(source: string): MathRun[] {
  const runs: MathRun[] = [];
  let buf = '';
  const flush = () => {
    if (!buf) return;
    runs.push({ kind: 'text', value: buf });
    buf = '';
  };
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if ((ch === '^' || ch === '_') && i + 1 < source.length) {
      flush();
      const { run, nextPos } = consumeScriptRuns(source, i);
      runs.push(run);
      i = nextPos;
      continue;
    }
    buf += ch;
    i++;
  }
  flush();
  return runs;
}

function isWrapAtomCore(ch: string): boolean {
  return /[A-Za-z0-9\u0391-\u03c9_]/.test(ch);
}

function isWrapAtomSuffix(ch: string): boolean {
  return ch === '%' || ch === '‰' || ch === '°' || ch === '℃' || ch === "'";
}

function isWrapAtomJoiner(ch: string): boolean {
  return '.:/\\-+*=^<>~|&−×÷±'.includes(ch);
}

function isWrapAsciiOpen(ch: string): boolean {
  return ch === '(' || ch === '[' || ch === '{';
}

function isWrapAsciiClose(ch: string): boolean {
  return ch === ')' || ch === ']' || ch === '}';
}

function isWrapSign(ch: string): boolean {
  return ch === '+' || ch === '-' || ch === '−' || ch === '±';
}

function canStartWrapAtom(chars: readonly string[], idx: number): boolean {
  const ch = chars[idx];
  if (ch === undefined) return false;
  if (isWrapAtomCore(ch)) return true;
  const nextCh = chars[idx + 1];
  return isWrapSign(ch) && nextCh !== undefined && /[0-9]/.test(nextCh);
}

function canAcceptAtomOpen(after: string | undefined): boolean {
  return (
    after !== undefined &&
    (isWrapAtomCore(after) ||
      isWrapAsciiOpen(after) ||
      isWrapAsciiClose(after) ||
      isWrapSign(after))
  );
}

function canAcceptAtomJoiner(after: string | undefined, after2: string | undefined): boolean {
  if (after === undefined) return false;
  if (isWrapAtomCore(after) || isWrapAsciiOpen(after)) return true;
  return isWrapSign(after) && after2 !== undefined && isWrapAtomCore(after2);
}

function readWrapAtom(
  chars: readonly string[],
  startIdx: number,
): { readonly text: string; readonly nextIdx: number } {
  let buf = chars[startIdx] ?? '';
  let parenDepth = 0;
  let i = startIdx + 1;
  while (i < chars.length) {
    const c = chars[i];
    if (c === undefined) break;
    if (isWrapAtomCore(c) || isWrapAtomSuffix(c)) {
      buf += c;
      i++;
      continue;
    }
    if (isWrapAsciiOpen(c) && canAcceptAtomOpen(chars[i + 1])) {
      buf += c;
      parenDepth++;
      i++;
      continue;
    }
    if (isWrapAsciiClose(c) && parenDepth > 0) {
      buf += c;
      parenDepth--;
      i++;
      continue;
    }
    if (
      (isWrapAtomJoiner(c) || (c === ',' && parenDepth > 0)) &&
      canAcceptAtomJoiner(chars[i + 1], chars[i + 2])
    ) {
      buf += c;
      i++;
      continue;
    }
    break;
  }
  return { text: buf, nextIdx: i };
}

function tokenizeWrapParagraph(paragraph: string): WrapToken[] {
  const chars = Array.from(paragraph);
  const tokens: WrapToken[] = [];
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    if (ch === undefined) break;
    if (/\s/.test(ch)) {
      while (i < chars.length && /\s/.test(chars[i] ?? '')) i++;
      tokens.push({ kind: 'space', text: ' ' });
      continue;
    }
    if (canStartWrapAtom(chars, i)) {
      const atom = readWrapAtom(chars, i);
      tokens.push({ kind: 'atom', text: atom.text });
      i = atom.nextIdx;
      continue;
    }
    tokens.push({ kind: 'char', text: ch });
    i++;
  }
  return tokens;
}

function isWrapNoStart(tok: WrapToken | undefined): boolean {
  return (
    tok !== undefined && tok.kind === 'char' && PRINCIPLE_WRAP_NO_START_CHARS.includes(tok.text)
  );
}

function isWrapNoEnd(tok: WrapToken | undefined): boolean {
  return tok !== undefined && tok.kind === 'char' && PRINCIPLE_WRAP_NO_END_CHARS.includes(tok.text);
}

function trimWrapSpaces(toks: readonly WrapToken[]): WrapToken[] {
  let start = 0;
  let end = toks.length;
  while (start < end && toks[start]?.kind === 'space') start++;
  while (end > start && toks[end - 1]?.kind === 'space') end--;
  return toks.slice(start, end);
}

function joinWrapTokens(toks: readonly WrapToken[]): string {
  let out = '';
  for (const tok of toks) out += tok.text;
  return out;
}

function countNonSpaceTokens(toks: readonly WrapToken[]): number {
  let count = 0;
  for (const tok of toks) {
    if (tok.kind !== 'space') count++;
  }
  return count;
}

function stripTrailingSpaces(toks: WrapToken[]): void {
  while (toks.length > 0 && toks[toks.length - 1]?.kind === 'space') {
    toks.pop();
  }
}

function pullTrailingNoEnd(candCur: WrapToken[], carry: WrapToken[]): void {
  while (countNonSpaceTokens(candCur) > 1 && isWrapNoEnd(candCur[candCur.length - 1])) {
    const popped = candCur.pop();
    if (popped) carry.unshift(popped);
    stripTrailingSpaces(candCur);
  }
}

function pullTokensForNoStart(candCur: WrapToken[], carry: WrapToken[]): boolean {
  let pulled = false;
  while (countNonSpaceTokens(candCur) > 1) {
    const popped = candCur.pop();
    if (!popped) break;
    carry.unshift(popped);
    if (popped.kind !== 'space') {
      pulled = true;
      if (!isWrapNoStart(popped)) break;
    }
  }
  stripTrailingSpaces(candCur);
  return pulled;
}

interface WrapContext {
  readonly limit: number;
  readonly eps: number;
  readonly measureWidth: (text: string) => number;
  readonly lines: string[];
}

function flushWrapLine(ctx: WrapContext, toks: readonly WrapToken[]): void {
  const trimmed = trimWrapSpaces(toks);
  if (trimmed.length > 0) ctx.lines.push(joinWrapTokens(trimmed));
}

function hardSplitToLines(ctx: WrapContext, text: string): WrapToken[] {
  const parts: string[] = [];
  let buf = '';
  for (const ch of Array.from(text)) {
    if (buf && ctx.measureWidth(buf + ch) > ctx.limit + ctx.eps) {
      parts.push(buf);
      buf = ch;
    } else {
      buf += ch;
    }
  }
  if (buf) parts.push(buf);
  for (let p = 0; p < parts.length - 1; p++) {
    const piece = parts[p];
    if (piece) ctx.lines.push(piece);
  }
  const last = parts[parts.length - 1];
  return last ? [{ kind: 'atom', text: last }] : [];
}

function resolveOverflowLine(ctx: WrapContext, cur: WrapToken[], tok: WrapToken): WrapToken[] {
  const tokWidth = ctx.measureWidth(tok.text);
  // 子情形 1：新 token 自身已超过整行宽（超长原子），仅拉回行尾孤立开括号并与之合并硬拆。
  if (tokWidth > ctx.limit + ctx.eps) {
    const candCur = trimWrapSpaces(cur);
    const carry: WrapToken[] = [];
    pullTrailingNoEnd(candCur, carry);
    flushWrapLine(ctx, candCur);
    return hardSplitToLines(ctx, joinWrapTokens(carry) + tok.text);
  }

  // 子情形 2：常规换行，按避头（新 token 不能落行首）与避尾（当前行尾不能留开括号）协同调整。
  const candCur = trimWrapSpaces(cur);
  const carry: WrapToken[] = [];
  if (isWrapNoStart(tok)) pullTokensForNoStart(candCur, carry);
  pullTrailingNoEnd(candCur, carry);

  const nextLineTokens = trimWrapSpaces([...carry, tok]);
  const nextLineFits = ctx.measureWidth(joinWrapTokens(nextLineTokens)) <= ctx.limit + ctx.eps;
  if (carry.length > 0 && countNonSpaceTokens(candCur) >= 1 && nextLineFits) {
    flushWrapLine(ctx, candCur);
    return nextLineTokens;
  }
  // 无法拉回或拉回后超宽时，在正常行宽下允许单标点悬挂于行尾，避免孤标点落行首。
  if (isWrapNoStart(tok) && ctx.limit >= tokWidth * 2 - ctx.eps) {
    flushWrapLine(ctx, [...trimWrapSpaces(cur), tok]);
    return [];
  }
  flushWrapLine(ctx, cur);
  return [tok];
}

function wrapSingleParagraph(ctx: WrapContext, paragraph: string): void {
  const tokens = tokenizeWrapParagraph(paragraph);
  let cur: WrapToken[] = [];
  let pendingSpace = false;

  for (const tok of tokens) {
    if (tok.kind === 'space') {
      if (cur.length > 0) pendingSpace = true;
      continue;
    }
    if (cur.length === 0) {
      pendingSpace = false;
      cur =
        ctx.measureWidth(tok.text) <= ctx.limit + ctx.eps ? [tok] : hardSplitToLines(ctx, tok.text);
      continue;
    }
    const candidate: WrapToken[] = pendingSpace
      ? [...cur, { kind: 'space', text: ' ' }, tok]
      : [...cur, tok];
    if (ctx.measureWidth(joinWrapTokens(candidate)) <= ctx.limit + ctx.eps) {
      cur = candidate;
      pendingSpace = false;
      continue;
    }
    pendingSpace = false;
    cur = resolveOverflowLine(ctx, cur, tok);
  }
  flushWrapLine(ctx, cur);
}

/**
 * 原理模板共享确定性折行纯函数（与 `PRINCIPLE_SHARED_PRELUDE` 中 `__pWrapTextLines` 逐规则同构）。
 */
export function wrapPrincipleTextLines(
  source: string,
  maxWidth: number,
  measureWidth: (text: string) => number,
): string[] {
  if (!source) return [];
  const ctx: WrapContext = {
    limit: Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : 0,
    eps: 1e-6,
    measureWidth,
    lines: [],
  };
  for (const paragraph of source.split(/\r?\n/)) {
    wrapSingleParagraph(ctx, paragraph);
  }
  return ctx.lines;
}
