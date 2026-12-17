import type { CustomSceneElementBox } from './types.js';

function skipQuotedLiteral(source: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < source.length) {
    if (source[i] === '\\') {
      i += 2;
      continue;
    }
    if (source[i] === quote) return i + 1;
    i++;
  }
  return i;
}

function scanTemplateExpression(source: string, start: number): { next: number; expr: string } {
  let i = start;
  let expr = '';
  let depth = 1;
  while (i < source.length && depth > 0) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') depth--;
    if (depth > 0) expr += source[i];
    i++;
  }
  return { next: i, expr };
}

function scanTemplateLiteral(source: string, start: number): { next: number; text: string } {
  // 保留模板字符串中的 ${...} 表达式供纯帧确定性扫描，剥离纯文本段避免误伤文案。
  let i = start + 1;
  let text = ' ';
  while (i < source.length) {
    if (source[i] === '\\') {
      i += 2;
      continue;
    }
    if (source[i] === '`') {
      i++;
      break;
    }
    if (source[i] === '$' && source[i + 1] === '{') {
      const scanned = scanTemplateExpression(source, i + 2);
      text += ' (' + scanned.expr + ') ';
      i = scanned.next;
      continue;
    }
    i++;
  }
  return { next: i, text: text + ' ' };
}

function skipComment(source: string, start: number): { next: number; text: string } | undefined {
  const ch = source[start];
  const next = source[start + 1];
  if (ch === '/' && next === '/') {
    let i = start + 2;
    while (i < source.length && source[i] !== '\n') i++;
    return { next: i, text: '' };
  }
  if (ch === '/' && next === '*') {
    let i = start + 2;
    while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++;
    return { next: i + 2, text: ' ' };
  }
  return undefined;
}

/** 剥离注释与字符串字面量，仅对可执行表达式做非确定性时间/环境扫描。 */
function stripCommentsAndLiterals(source: string): string {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const comment = skipComment(source, i);
    if (comment) {
      out += comment.text;
      i = comment.next;
      continue;
    }
    const ch = source[i];
    if (ch === '"' || ch === "'") {
      i = skipQuotedLiteral(source, i, ch);
      out += ' "" ';
      continue;
    }
    if (ch === '`') {
      const scanned = scanTemplateLiteral(source, i);
      out += scanned.text;
      i = scanned.next;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** 预览与离屏导出的宿主窗口环境不同，屏蔽窗口尺寸与系统外观变量以保持双端逐帧一致。 */
export const ENVIRONMENT_GLOBALS = [
  'window',
  'document',
  'crypto',
  'matchMedia',
  'screen',
  'devicePixelRatio',
  'innerWidth',
  'innerHeight',
  'outerWidth',
  'outerHeight',
  'visualViewport',
  'navigator',
] as const;

const ENVIRONMENT_IDENTIFIER = new RegExp(
  String.raw`(?<![$\p{ID_Continue}\u200c\u200d])(?:${ENVIRONMENT_GLOBALS.join('|')})(?![$\p{ID_Continue}\u200c\u200d])`,
  'gu',
);

const NONDETERMINISTIC_PATTERNS: readonly [RegExp, string][] = [
  [/\bimport\s*(?:[\w*{('"`]|\()/, '自定义画面是单文件模块，不支持 import 外部模块'],
  [/\bexport\s*(?:type\s*)?(?:\*|\{[^}]*\}\s*from\b)/, '自定义画面不支持转出外部模块'],
  [/\brequire\s*\(/, '自定义画面不支持调用 require'],
  [/\bMath\s*\.\s*random\b/, '自定义画面禁止使用 Math.random，请改用 ctx.rand 或基于帧号计算'],
  [
    /\b(?:Date|performance|setTimeout|setInterval|setImmediate|requestAnimationFrame)\b/,
    '自定义画面禁止读取挂钟时间或注册异步定时器，请使用 ctx.timeSec / ctx.frameIndex',
  ],
  [
    /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource)\b/,
    '自定义画面禁止发起异步网络请求，作品素材请通过 lt-asset://<assetId> 或 ctx.assets 引用',
  ],
];

/** 仅校验纯帧确定性底线（禁挂钟、真随机、异步定时器、网络与窗口环境差异），不限制任何语言计算与缓冲区能力。 */
export function validateCustomSceneCode(source: string): void {
  if (!source.trim()) throw new Error('自定义画面源码为空');
  const code = stripCommentsAndLiterals(source);
  for (const [pattern, message] of NONDETERMINISTIC_PATTERNS) {
    if (pattern.test(code)) throw new Error(message);
  }
  for (const match of code.matchAll(ENVIRONMENT_IDENTIFIER)) {
    const before = code.slice(0, match.index).trimEnd();
    if (before.endsWith('.') && !before.endsWith('...')) continue;
    const after = code.slice(match.index + match[0].length).trimStart();
    if (/[{,]$/.test(before) && after.startsWith(':')) continue;
    throw new Error(
      '自定义画面禁止读取宿主设备或窗口环境，请使用 ctx.width / ctx.height 与 ctx.theme',
    );
  }
}

/** 移除 SVG 片段中无意义的 `<script>` 标签，完整保留全部矢量、滤镜、样式、foreignObject 与素材引用。 */
export function normalizeCustomSceneSvg(raw: string): string {
  return raw
    .replace(/<\s*script\b[\s\S]*?(?:<\s*\/\s*script\s*>|\/>)/gi, '')
    .replace(/<\s*script\b[^>]*>/gi, '');
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseSingleElementBox(item: unknown): CustomSceneElementBox | undefined {
  if (!item || typeof item !== 'object') return undefined;
  const record = item as {
    id?: unknown;
    box?: { x?: unknown; y?: unknown; width?: unknown; height?: unknown };
    opaqueBackdrop?: unknown;
  };
  if (typeof record.id !== 'string' || record.id.trim().length === 0 || !record.box) {
    return undefined;
  }
  const { x, y, width, height } = record.box;
  if (
    !isFiniteNumber(x) ||
    !isFiniteNumber(y) ||
    !isFiniteNumber(width) ||
    width <= 0 ||
    !isFiniteNumber(height) ||
    height <= 0
  ) {
    return undefined;
  }
  return {
    id: record.id,
    box: { x, y, width, height },
    ...(record.opaqueBackdrop === true ? { opaqueBackdrop: true } : {}),
  };
}

/** 只接受有限、正面积的局部框。显式空数组表示本帧无前景，缺省或全部无效不能据此隐藏画面。 */
export function parseCustomSceneElementBoxes(raw: unknown): CustomSceneElementBox[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  if (raw.length === 0) return [];
  const valid: CustomSceneElementBox[] = [];
  for (const item of raw) {
    const parsed = parseSingleElementBox(item);
    if (parsed) valid.push(parsed);
  }
  return valid.length > 0 ? valid : undefined;
}
