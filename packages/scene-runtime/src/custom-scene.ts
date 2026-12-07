import type { RationalFps, WorkVisualTheme } from '@linetest/contracts';
import type { Box } from './frame-types.js';

/** 传入自定义画面纯函数的确定性帧上下文，不含挂钟时间、随机数或 DOM 句柄。 */
export interface CustomSceneContext {
  readonly frameIndex: number;
  readonly localFrame: number;
  readonly totalFrames: number;
  readonly progress: number;
  readonly width: number;
  readonly height: number;
  readonly fps: Readonly<RationalFps>;
  readonly theme: Readonly<WorkVisualTheme>;
  readonly props: Readonly<Record<string, unknown>>;
}

/** 自定义画面可选返回的子元素包围盒，用于排版质检与预览命中区。 */
export interface CustomSceneElementBox {
  readonly id: string;
  readonly box: Box;
}

/** 自定义画面纯函数求值结果：安全静态 SVG 片段，可选附带子元素区域。 */
export interface CustomSceneResult {
  readonly svg: string;
  readonly elements?: readonly CustomSceneElementBox[];
}

/** 宿主按作品相对路径提供的已转译自定义画面源码映射。 */
export type CustomSceneSources = Readonly<Record<string, string>>;

/** 剥离注释与字符串字面量，使静态安全扫描只检测可执行代码而不误伤文案中的单词。 */
function stripCommentsAndLiterals(source: string): string {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < source.length) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      out += ' "" ';
      continue;
    }
    if (ch === '`') {
      // 保留模板字符串中的 ${...} 表达式供安全扫描，只剥离纯文本段。
      i++;
      out += ' ';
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
          i += 2;
          out += ' (';
          let depth = 1;
          while (i < source.length && depth > 0) {
            if (source[i] === '{') depth++;
            else if (source[i] === '}') depth--;
            if (depth > 0) out += source[i];
            i++;
          }
          out += ') ';
          continue;
        }
        i++;
      }
      out += ' ';
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

const FORBIDDEN_PATTERNS: readonly [RegExp, string][] = [
  [/\bimport\s*(?:[\w*{('"`]|\()/, '自定义画面禁止 import 外部或动态模块'],
  [/\bexport\b[^;\n]*\bfrom\b/, '自定义画面禁止转出外部模块'],
  [/\brequire\s*\(/, '自定义画面禁止调用 require'],
  [/\bMath\s*\.\s*random\b/, '自定义画面禁止使用 Math.random，请改用基于帧号的确定性计算'],
  [
    /\b(?:Date|performance|setTimeout|setInterval|setImmediate|requestAnimationFrame)\b/,
    '自定义画面禁止读取挂钟时间或注册异步定时器',
  ],
  [
    /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|navigator|location|localStorage|sessionStorage|indexedDB)\b/,
    '自定义画面禁止访问网络或浏览器存储',
  ],
  [
    /\b(?:window|document|globalThis|self|process|global|Buffer|Function|eval)\b/,
    '自定义画面禁止访问宿主全局对象或动态求值',
  ],
  [/\b(?:__proto__|constructor|prototype)\b/, '自定义画面禁止访问原型链反射属性'],
];

/** 静态校验自定义画面代码是否遵守纯帧确定性与零外部访问边界。 */
export function validateCustomSceneCode(source: string): void {
  if (!source.trim()) throw new Error('自定义画面源码为空');
  const code = stripCommentsAndLiterals(source);
  for (const [pattern, message] of FORBIDDEN_PATTERNS) {
    if (pattern.test(code)) throw new Error(message);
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

const SAFE_MATH = Object.freeze({
  E: Math.E,
  LN2: Math.LN2,
  LN10: Math.LN10,
  LOG2E: Math.LOG2E,
  LOG10E: Math.LOG10E,
  PI: Math.PI,
  SQRT1_2: Math.SQRT1_2,
  SQRT2: Math.SQRT2,
  abs: Math.abs,
  acos: Math.acos,
  acosh: Math.acosh,
  asin: Math.asin,
  asinh: Math.asinh,
  atan: Math.atan,
  atan2: Math.atan2,
  atanh: Math.atanh,
  cbrt: Math.cbrt,
  ceil: Math.ceil,
  clz32: Math.clz32,
  cos: Math.cos,
  cosh: Math.cosh,
  exp: Math.exp,
  expm1: Math.expm1,
  floor: Math.floor,
  fround: Math.fround,
  hypot: Math.hypot,
  imul: Math.imul,
  log: Math.log,
  log1p: Math.log1p,
  log10: Math.log10,
  log2: Math.log2,
  max: Math.max,
  min: Math.min,
  pow: Math.pow,
  round: Math.round,
  sign: Math.sign,
  sin: Math.sin,
  sinh: Math.sinh,
  sqrt: Math.sqrt,
  tan: Math.tan,
  tanh: Math.tanh,
  trunc: Math.trunc,
  random(): never {
    throw new Error('自定义画面禁止使用 Math.random，请改用基于帧号的确定性计算');
  },
});

type CompiledEvaluator = (ctx: CustomSceneContext) => CustomSceneResult;
const compiledCache = new Map<string, CompiledEvaluator>();

/** 将无外部导入的 ES 模块转写为返回入口纯函数的封闭脚本体。 */
function rewriteModuleExports(source: string): string {
  let body = source;
  body = body.replace(
    /\bexport\s+default\s+function\s+([A-Za-z_$][\w$]*)/,
    'const __defaultExport = function $1',
  );
  body = body.replace(/\bexport\s+default\s+/, 'const __defaultExport = ');
  body = body.replace(/\bexport\s+(?=(?:async\s+)?function\b|const\b|let\b|var\b|class\b)/g, '');
  return (
    '"use strict";\n' +
    body +
    '\nreturn (typeof renderFrame === "function" ? renderFrame : typeof evalFrame === "function" ? evalFrame : typeof __defaultExport === "function" ? __defaultExport : undefined);'
  );
}

/**
 * 在受限词法沙箱中编译并缓存已去除 TS 类型的自定义画面模块：
 * 屏蔽所有挂钟、网络、DOM 与全局对象，并用冻结版 SAFE_MATH 阻断随机数。
 */
export function compileCustomScene(jsSource: string): CompiledEvaluator {
  const cached = compiledCache.get(jsSource);
  if (cached) return cached;
  validateCustomSceneCode(jsSource);
  const body = rewriteModuleExports(jsSource);
  const shadowed = [
    'Math',
    'Date',
    'performance',
    'setTimeout',
    'setInterval',
    'requestAnimationFrame',
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'window',
    'document',
    'globalThis',
    'self',
    'process',
    'global',
    'require',
    'module',
    'exports',
    'Function',
  ] as const;
  const factory = new Function(...shadowed, body) as (
    math: typeof SAFE_MATH,
    ...rest: undefined[]
  ) => unknown;
  const entry = factory(SAFE_MATH, ...shadowed.slice(1).map(() => undefined));
  if (typeof entry !== 'function')
    throw new Error('自定义画面必须导出 renderFrame(ctx)、evalFrame(ctx) 或默认纯函数');
  const evaluator: CompiledEvaluator = (ctx) => {
    const raw = (entry as (c: CustomSceneContext) => unknown)(ctx);
    if (typeof raw === 'string') return { svg: sanitizeCustomSceneSvg(raw) };
    if (raw && typeof raw === 'object' && 'svg' in raw && typeof raw.svg === 'string') {
      const elements =
        'elements' in raw && Array.isArray(raw.elements)
          ? raw.elements.filter(
              (item): item is CustomSceneElementBox =>
                Boolean(item) &&
                typeof item === 'object' &&
                typeof item.id === 'string' &&
                Boolean(item.box) &&
                typeof item.box.x === 'number' &&
                typeof item.box.y === 'number' &&
                typeof item.box.width === 'number' &&
                typeof item.box.height === 'number',
            )
          : undefined;
      return {
        svg: sanitizeCustomSceneSvg(raw.svg),
        ...(elements?.length ? { elements } : {}),
      };
    }
    throw new Error('自定义画面纯函数必须返回 SVG 字符串或 { svg } 对象');
  };
  compiledCache.set(jsSource, evaluator);
  if (compiledCache.size > 32) {
    const oldest = compiledCache.keys().next();
    if (!oldest.done) compiledCache.delete(oldest.value);
  }
  return evaluator;
}

/** 对已转译的自定义画面模块按帧求值，返回经过净化的 SVG 片段。 */
export function evaluateCustomScene(jsSource: string, ctx: CustomSceneContext): CustomSceneResult {
  const frozenCtx: CustomSceneContext = Object.freeze({
    ...ctx,
    fps: Object.freeze({ ...ctx.fps }),
    theme: Object.freeze({ ...ctx.theme }),
    props: Object.freeze({ ...ctx.props }),
  });
  return compileCustomScene(jsSource)(frozenCtx);
}
