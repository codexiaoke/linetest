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
  // 保留模板字符串中的 ${...} 表达式供安全扫描，只剥离纯文本段。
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

/** 剥离注释与字符串字面量，使静态安全扫描只检测可执行代码而不误伤文案中的单词。 */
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

/** 预览、测量和导出的宿主环境可能不同，静态扫描与编译时的词法屏蔽共用这份名单。 */
export const ENVIRONMENT_GLOBALS = [
  'crypto',
  'matchMedia',
  'getComputedStyle',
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

const FORBIDDEN_PATTERNS: readonly [RegExp, string][] = [
  [/\bimport\s*(?:[\w*{('"`]|\()/, '自定义画面禁止 import 外部或动态模块'],
  // 只识别转出语法，避免把同一行 renderFrame 中的 highlights[].from 误判成模块来源。
  [/\bexport\s*(?:type\s*)?(?:\*|\{[^}]*\}\s*from\b)/, '自定义画面禁止转出外部模块'],
  [/\brequire\s*\(/, '自定义画面禁止调用 require'],
  [/\bMath\s*\.\s*random\b/, '自定义画面禁止使用 Math.random，请改用基于帧号的确定性计算'],
  [
    /\b(?:Date|performance|setTimeout|setInterval|setImmediate|requestAnimationFrame)\b/,
    '自定义画面禁止读取挂钟时间或注册异步定时器',
  ],
  [
    /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|location|localStorage|sessionStorage|indexedDB)\b/,
    '自定义画面禁止访问网络或浏览器存储',
  ],
  [
    /\b(?:window|document|globalThis|self|linetest|electron|process|global|Buffer|Function|eval|importScripts)\b/,
    '自定义画面禁止访问宿主全局对象或动态求值',
  ],
  [
    /\b(?:Reflect|Proxy|WebAssembly|Worker|SharedWorker|ServiceWorker|BroadcastChannel|MessageChannel|Atomics|FinalizationRegistry|WeakRef|with|arguments)\b/,
    '自定义画面禁止使用元编程代理、跨线程通道或非受控特性',
  ],
  [
    /\b(?:ArrayBuffer|SharedArrayBuffer|DataView|Int8Array|Uint8Array|Uint8ClampedArray|Int16Array|Uint16Array|Int32Array|Uint32Array|Float16Array|Float64Array|BigInt64Array|BigUint64Array)\b/,
    '自定义画面禁止直接分配底层二进制缓冲区',
  ],
  [
    /\b(?:__proto__|constructor|prototype|getPrototypeOf|setPrototypeOf|defineProperty|defineProperties|getOwnPropertyDescriptor|getOwnPropertyDescriptors|getOwnPropertyNames|getOwnPropertySymbols|__defineGetter__|__defineSetter__|__lookupGetter__|__lookupSetter__|prepareStackTrace|captureStackTrace)\b/,
    '自定义画面禁止访问原型链反射属性',
  ],
];

/** 静态校验自定义画面代码是否遵守纯帧确定性与零外部访问边界。 */
export function validateCustomSceneCode(source: string): void {
  if (!source.trim()) throw new Error('自定义画面源码为空');
  const code = stripCommentsAndLiterals(source);
  for (const [pattern, message] of FORBIDDEN_PATTERNS) {
    if (pattern.test(code)) throw new Error(message);
  }
  for (const match of code.matchAll(ENVIRONMENT_IDENTIFIER)) {
    // 点号后的属性和对象键没有读取全局变量，展开运算符后的表达式仍需检查。
    const before = code.slice(0, match.index).trimEnd();
    if (before.endsWith('.') && !before.endsWith('...')) continue;
    const after = code.slice(match.index + match[0].length).trimStart();
    if (/[{,]$/.test(before) && after.startsWith(':')) continue;
    throw new Error('自定义画面禁止读取系统或软件外观及设备环境，请使用作品主题和画面尺寸');
  }
}

/** 净化自定义画面产出的静态 SVG 片段，剥离脚本、事件属性、外链资源与危险标签。 */
export function sanitizeCustomSceneSvg(raw: string): string {
  let svg = raw;
  // 剥离脚本、外部对象与样式表注入节点。
  svg = svg.replace(
    /<\s*(script|foreignObject|iframe|object|embed|link|meta|style)\b[\s\S]*?(?:<\s*\/\s*\1\s*>|\/>)/gi,
    '',
  );
  svg = svg.replace(/<\s*(script|foreignObject|iframe|object|embed|link|meta|style)\b[^>]*>/gi, '');
  // 剥离内联事件处理器（onclick / onload 等）。
  svg = svg.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  // 拒绝 javascript:/vbscript:/外部 http(s):// 资源引用，仅允许页内 #id 锚点与内嵌位图。
  svg = svg.replace(
    /\s+(?:xlink:)?(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
    (match, dq: string | undefined, sq: string | undefined) => {
      const value = (dq ?? sq ?? '').trim();
      if (/^#[A-Za-z0-9_-]+$/.test(value)) return match;
      if (/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(value)) return match;
      return '';
    },
  );
  svg = svg.replace(/url\s*\(\s*['"]?\s*(?!#[A-Za-z0-9_-]+\s*['"]?\s*\))[^)]*\)/gi, 'none');
  return svg;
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
