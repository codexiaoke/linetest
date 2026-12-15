import type { CustomSceneRuntime } from '@linetest/contracts';
import { renderVectorIconSvg, VECTOR_ICON_NAMES } from '../core/vector-icons.js';
import { createDeterministicRng, MOTION_TOOLKIT } from '../motion/motion-toolkit.js';
import type {
  CompiledCustomSceneModule,
  CustomSceneContext,
  CustomSceneElementBox,
  CustomSceneResult,
} from './types.js';
import {
  ENVIRONMENT_GLOBALS,
  parseCustomSceneElementBoxes,
  sanitizeCustomSceneSvg,
  validateCustomSceneCode,
} from './validator.js';

export type {
  CompiledCustomSceneModule,
  CustomSceneContext,
  CustomSceneElementBox,
  CustomSceneResult,
  CustomSceneSources,
  HtmlScenePointerContext,
} from './types.js';
export { parseCustomSceneElementBoxes, sanitizeCustomSceneSvg, validateCustomSceneCode };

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
