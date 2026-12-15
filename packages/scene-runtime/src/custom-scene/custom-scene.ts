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
  createCustomSceneFactory,
  lockCustomSceneFunctionConstructors,
  SAFE_MATH,
  SAFE_OBJECT,
  SafeFloat32Array,
  setCustomSceneFactory,
  withLockedFunctionConstructors,
  type CustomSceneFactory,
} from './sandbox.js';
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
export type { CustomSceneFactory };
export {
  lockCustomSceneFunctionConstructors,
  parseCustomSceneElementBoxes,
  sanitizeCustomSceneSvg,
  setCustomSceneFactory,
  validateCustomSceneCode,
};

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
  const wrapSync = <Args extends readonly unknown[], R>(fn: (...args: Args) => R) => {
    return (...args: Args): R => withLockedFunctionConstructors(() => fn(...args));
  };
  return Object.freeze({
    ...(exported.setup ? { setup: wrapSync(exported.setup) } : {}),
    renderFrame: wrapSync(exported.renderFrame),
    ...(exported.pointerPath ? { pointerPath: wrapSync(exported.pointerPath) } : {}),
    ...(exported.measureElements ? { measureElements: wrapSync(exported.measureElements) } : {}),
    ...(exported.dispose ? { dispose: wrapSync(exported.dispose) } : {}),
  });
}

const SHADOWED_UNDEFINED_GLOBALS = [
  ...ENVIRONMENT_GLOBALS,
  'Date',
  'performance',
  'setTimeout',
  'setInterval',
  'setImmediate',
  'requestAnimationFrame',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'window',
  'document',
  'globalThis',
  'self',
  'opener',
  'location',
  'linetest',
  'electron',
  'process',
  'global',
  'Buffer',
  'require',
  'module',
  'exports',
  'Function',
  'Reflect',
  'Proxy',
  'WebAssembly',
  'Worker',
  'SharedWorker',
  'ServiceWorker',
  'BroadcastChannel',
  'MessageChannel',
  'Atomics',
  'ArrayBuffer',
  'SharedArrayBuffer',
  'DataView',
  'Int8Array',
  'Uint8Array',
  'Uint8ClampedArray',
  'Int16Array',
  'Uint16Array',
  'Int32Array',
  'Uint32Array',
  'Float16Array',
  'Float64Array',
  'BigInt64Array',
  'BigUint64Array',
  'FinalizationRegistry',
  'WeakRef',
  'importScripts',
] as const;

/**
 * 在受限词法沙箱中编译并缓存已去除 TS 类型的自定义画面模块（支持 svg / html / canvas2d / three）：
 * 屏蔽所有挂钟、网络、DOM、反射、堆外缓冲区与全局对象，并用冻结版 SAFE_MATH / SAFE_OBJECT 阻断逃逸。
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
  const params = ['Math', 'Object', 'Float32Array', ...SHADOWED_UNDEFINED_GLOBALS];
  const values: readonly unknown[] = [
    SAFE_MATH,
    SAFE_OBJECT,
    SafeFloat32Array,
    ...SHADOWED_UNDEFINED_GLOBALS.map(() => undefined),
  ];
  const factory = createCustomSceneFactory(params, values, body);
  const create = () => readCustomSceneModule(factory(), runtime);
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
  return parseCustomSceneElementBoxes(mod.measureElements(freezeCustomSceneContext(ctx)));
}
