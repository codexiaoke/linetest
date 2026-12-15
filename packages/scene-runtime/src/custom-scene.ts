import type { CustomSceneRuntime, RationalFps, WorkVisualTheme } from '@linetest/contracts';
import type { Box } from './frame-types.js';
import {
  createDeterministicRng,
  MOTION_TOOLKIT,
  type DeterministicRng,
  type MotionToolkit,
} from './motion-toolkit.js';
import {
  renderVectorIconSvg,
  VECTOR_ICON_NAMES,
  type VectorIconName,
  type VectorIconSvgOptions,
} from './vector-icons.js';

/** 传入自定义画面纯函数的确定性帧上下文，不含挂钟时间、随机数或 DOM 句柄。 */
export interface CustomSceneContext {
  readonly frameIndex: number;
  readonly localFrame: number;
  readonly totalFrames: number;
  readonly progress: number;
  readonly timeSec?: number;
  readonly width: number;
  readonly height: number;
  readonly fps: Readonly<RationalFps>;
  readonly theme: Readonly<WorkVisualTheme>;
  readonly props: Readonly<Record<string, unknown>>;
  /** 未传入时由宿主统一注入冻结的动效库，含坐标运镜、弹入、压暗和错峰。 */
  readonly motion?: MotionToolkit;
  readonly rand?: DeterministicRng;
  /** 渲染内置 48 枚 24×24 线性矢量图标为 `<g>` SVG 片段。 */
  readonly icon?: (name: VectorIconName | (string & {}), options?: VectorIconSvgOptions) => string;
  /** 内置矢量图标名称只读列表。 */
  readonly icons?: readonly VectorIconName[];
}

/** 光标路径只读取静态输入，时长单位为秒，与当前抽帧位置无关。 */
export interface HtmlScenePointerContext {
  readonly width: number;
  readonly height: number;
  readonly durationSec: number;
  readonly props: Readonly<Record<string, unknown>>;
}

/** 经词法沙箱编译后的自定义画面模块接口，统一承载 SVG、HTML 和画布运行时。 */
export interface CompiledCustomSceneModule {
  readonly setup?: (env: unknown) => unknown;
  readonly renderFrame: (ctx: unknown, state?: unknown) => unknown;
  /** HTML 画面可选导出整段光标轨迹，宿主校验后用于绘制和排点击音效。 */
  readonly pointerPath?: (ctx: HtmlScenePointerContext) => unknown;
  /** 可选纯函数：上报当前帧真实前景内容的局部包围盒，供 `inspectFrameLayout` 做精准安全区与字幕重叠检查。 */
  readonly measureElements?: (ctx: CustomSceneContext) => unknown;
  readonly dispose?: (state: unknown) => void;
}

/** 自定义画面可选返回的子元素包围盒，用于排版质检与预览命中区。 */
export interface CustomSceneElementBox {
  readonly id: string;
  readonly box: Box;
  /** 为 true 时声明该区域是不透明遮蔽底板（如全画幅原理模板背景），完全覆盖下层元素时免报下层告警。 */
  readonly opaqueBackdrop?: boolean;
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

// 预览、测量和导出的宿主环境可能不同，静态扫描与编译时的词法屏蔽共用这份名单。
const ENVIRONMENT_GLOBALS = [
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
];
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
const compiledModuleCache = new Map<string, () => CompiledCustomSceneModule>();
const compiledCache = new Map<string, CompiledEvaluator>();

/** 将无外部导入的 ES 模块转写为返回入口句柄集合的封闭脚本体。 */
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
    '\nreturn {\n' +
    '  setup: typeof setup === "function" ? setup : undefined,\n' +
    '  pointerPath: typeof pointerPath === "function" ? pointerPath : undefined,\n' +
    '  renderFrame: typeof renderFrame === "function" ? renderFrame : typeof evalFrame === "function" ? evalFrame : typeof __defaultExport === "function" ? __defaultExport : undefined,\n' +
    '  measureElements: typeof measureElements === "function" ? measureElements : undefined,\n' +
    '  dispose: typeof dispose === "function" ? dispose : undefined,\n' +
    '};'
  );
}

/**
 * 在受限词法沙箱中编译并缓存已去除 TS 类型的自定义画面模块（支持 svg / html / canvas2d / three）：
 * 屏蔽所有挂钟、网络、DOM 与全局对象，并用冻结版 SAFE_MATH 阻断随机数。
 */
export function compileCustomSceneModule(
  jsSource: string,
  runtime: CustomSceneRuntime = 'svg',
): CompiledCustomSceneModule {
  const cacheKey = runtime + '\0' + jsSource;
  const cached = compiledModuleCache.get(cacheKey);
  if (cached) return cached();
  validateCustomSceneCode(jsSource);
  const body = rewriteModuleExports(jsSource);
  const shadowed = [
    'Math',
    ...ENVIRONMENT_GLOBALS,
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
  const create = () =>
    readCustomSceneModule(factory(SAFE_MATH, ...shadowed.slice(1).map(() => undefined)), runtime);
  const mod = create();
  // HTML 的点击表也在渲染之外单独求值。只缓存编译产物，避免跨次复用模块变量让声音与画面分叉。
  compiledModuleCache.set(cacheKey, runtime === 'html' ? create : () => mod);
  if (compiledModuleCache.size > 48) {
    const oldest = compiledModuleCache.keys().next();
    if (!oldest.done) compiledModuleCache.delete(oldest.value);
  }
  return mod;
}

function readCustomSceneModule(
  raw: unknown,
  runtime: CustomSceneRuntime,
): CompiledCustomSceneModule {
  const exported = raw as Partial<CompiledCustomSceneModule> | undefined;
  if (!exported || typeof exported.renderFrame !== 'function') {
    throw new Error(
      runtime === 'svg' || runtime === 'html'
        ? '自定义画面必须导出 renderFrame(ctx)、evalFrame(ctx) 或默认纯函数'
        : `自定义 ${runtime} 画面必须导出 renderFrame(ctx, state) 或 evalFrame(ctx, state) 纯函数`,
    );
  }
  return Object.freeze({
    ...(exported.setup ? { setup: exported.setup } : {}),
    renderFrame: exported.renderFrame,
    ...(exported.pointerPath ? { pointerPath: exported.pointerPath } : {}),
    ...(exported.measureElements ? { measureElements: exported.measureElements } : {}),
    ...(exported.dispose ? { dispose: exported.dispose } : {}),
  });
}

/** SVG 与 HTML 只上报局部坐标有限、面积为正的内容框。 */
export function parseCustomSceneElementBoxes(raw: unknown): CustomSceneElementBox[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const valid: CustomSceneElementBox[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as {
      id?: unknown;
      box?: { x?: unknown; y?: unknown; width?: unknown; height?: unknown };
      opaqueBackdrop?: unknown;
    };
    if (
      typeof record.id !== 'string' ||
      record.id.trim().length === 0 ||
      !record.box ||
      typeof record.box.x !== 'number' ||
      !Number.isFinite(record.box.x) ||
      typeof record.box.y !== 'number' ||
      !Number.isFinite(record.box.y) ||
      typeof record.box.width !== 'number' ||
      !Number.isFinite(record.box.width) ||
      record.box.width <= 0 ||
      typeof record.box.height !== 'number' ||
      !Number.isFinite(record.box.height) ||
      record.box.height <= 0
    ) {
      continue;
    }
    valid.push({
      id: record.id,
      box: {
        x: record.box.x,
        y: record.box.y,
        width: record.box.width,
        height: record.box.height,
      },
      ...(record.opaqueBackdrop === true ? { opaqueBackdrop: true } : {}),
    });
  }
  return valid.length > 0 ? valid : undefined;
}

/**
 * 在受限词法沙箱中编译并缓存纯 SVG 自定义画面求值器，保留原有直接调用接口。
 */
export function compileCustomScene(jsSource: string): CompiledEvaluator {
  const cached = compiledCache.get(jsSource);
  if (cached) return cached;
  const mod = compileCustomSceneModule(jsSource, 'svg');
  const evaluator: CompiledEvaluator = (ctx) => {
    const raw = mod.renderFrame(ctx);
    if (typeof raw === 'string') return { svg: sanitizeCustomSceneSvg(raw) };
    if (raw && typeof raw === 'object' && 'svg' in raw && typeof raw.svg === 'string') {
      const elements = 'elements' in raw ? parseCustomSceneElementBoxes(raw.elements) : undefined;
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

/** 各运行时按绝对帧号重建只读上下文，动效与确定性随机序列不依赖上一帧。 */
export function freezeCustomSceneContext(ctx: CustomSceneContext) {
  const timeSec =
    ctx.timeSec ??
    (ctx.fps.numerator > 0 ? (ctx.localFrame * ctx.fps.denominator) / ctx.fps.numerator : 0);
  return Object.freeze({
    ...ctx,
    timeSec,
    fps: Object.freeze({ ...ctx.fps }),
    theme: Object.freeze({ ...ctx.theme }),
    props: Object.freeze({ ...ctx.props }),
    motion: ctx.motion ?? MOTION_TOOLKIT,
    rand: ctx.rand ?? createDeterministicRng('linetest-scene'),
    icon: ctx.icon ?? renderVectorIconSvg,
    icons: ctx.icons ?? VECTOR_ICON_NAMES,
  });
}

/** 对已转译的 SVG 自定义画面模块按帧求值，自动注入确定性 timeSec、motion、rand 与内置矢量图标助手。 */
export function evaluateCustomScene(jsSource: string, ctx: CustomSceneContext): CustomSceneResult {
  return compileCustomScene(jsSource)(freezeCustomSceneContext(ctx));
}

/**
 * 若自定义画面模块导出了纯函数 `measureElements(ctx)`，则在受限沙箱内同步求值并返回有效子元素包围盒；
 * 用于 Canvas 2D / Three.js 模板上报真实前景内容框，供 `inspectFrameLayout` 消除全幅底板误报并检出真实字幕重叠。
 */
export function evaluateCustomSceneElements(
  jsSource: string,
  ctx: CustomSceneContext,
  runtime: CustomSceneRuntime = 'canvas2d',
): CustomSceneElementBox[] | undefined {
  const mod = compileCustomSceneModule(jsSource, runtime);
  if (!mod.measureElements) return undefined;
  const raw = mod.measureElements(freezeCustomSceneContext(ctx));
  // 若 measureElements 显式返回空数组（例如多阶段 dip 过渡谷底无可见前景），保留 [] 而非退回 undefined，
  // 以便 evalFrame 区分「当前帧无前景元素」与「模板未导出 measureElements」。
  if (Array.isArray(raw) && raw.length === 0) return [];
  return parseCustomSceneElementBoxes(raw);
}
