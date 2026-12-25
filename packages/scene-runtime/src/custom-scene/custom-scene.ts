import { FILM_FONT_STACKS, filmTheme } from '@linetest/contracts';
import type { CustomSceneRuntime } from '@linetest/contracts';
import { buildInlineAssetUrl } from '../core/inline-media.js';
import { renderVectorIconSvg, VECTOR_ICON_NAMES } from '../core/vector-icons.js';
import {
  createAudioReactive,
  createDeterministicRng,
  MOTION_TOOLKIT,
} from '../motion/motion-toolkit.js';
import type {
  CompiledCustomSceneModule,
  CustomSceneContext,
  CustomSceneElementBox,
  CustomSceneResult,
} from './types.js';
import {
  createCustomSceneFactory,
  SAFE_MATH,
  setCustomSceneFactory,
  type CustomSceneFactory,
} from './sandbox.js';
import {
  ENVIRONMENT_GLOBALS,
  normalizeCustomSceneSvg,
  parseCustomSceneElementBoxes,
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
  normalizeCustomSceneSvg,
  parseCustomSceneElementBoxes,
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

const missingEntryMessages: Record<CustomSceneRuntime, string> = {
  html: '自定义 html 画面必须导出 renderFrame(ctx)、evalFrame(ctx) 或默认纯函数，并返回 { html, css }',
  svg: '自定义 svg 画面必须导出 renderFrame(ctx)、evalFrame(ctx) 或默认纯函数，并返回 SVG 字符串或 { svg }',
  canvas2d:
    '自定义 canvas2d 画面必须导出 renderFrame(ctx, state) 或 evalFrame(ctx, state) 纯函数（可选 setup(env)），通过 ctx.ctx2d 绘图',
  three:
    '自定义 three 画面必须导出 renderFrame(ctx, state) 或 evalFrame(ctx, state) 纯函数（配合 setup(env) 构建三维场景）',
};

function readCustomSceneModule(
  raw: unknown,
  runtime: CustomSceneRuntime,
): CompiledCustomSceneModule {
  const exported = raw as Partial<CompiledCustomSceneModule> | undefined;
  if (!exported || typeof exported.renderFrame !== 'function') {
    throw new Error(missingEntryMessages[runtime]);
  }
  return Object.freeze({
    ...(exported.setup ? { setup: exported.setup } : {}),
    renderFrame: exported.renderFrame,
    ...(exported.pointerPath ? { pointerPath: exported.pointerPath } : {}),
    ...(exported.measureElements ? { measureElements: exported.measureElements } : {}),
    ...(exported.dispose ? { dispose: exported.dispose } : {}),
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
  'linetest',
  'electron',
  'process',
  'require',
  'module',
  'exports',
] as const;

/**
 * 编译并缓存已去除 TS 类型的自定义画面模块（支持 svg / html / canvas2d / three）：
 * 仅屏蔽破坏纯帧确定性的挂钟时间、网络与宿主窗口变量，完整开放 TypedArray 与原生 JS 计算能力。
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
  const params = ['Math', ...SHADOWED_UNDEFINED_GLOBALS];
  const values: readonly unknown[] = [
    SAFE_MATH,
    ...SHADOWED_UNDEFINED_GLOBALS.map(() => undefined),
  ];
  const factory = createCustomSceneFactory(params, values, body);
  const create = () => readCustomSceneModule(factory(), runtime);
  const mod = create();
  compiledModuleCache.set(cacheKey, runtime === 'html' ? create : () => mod);
  if (compiledModuleCache.size > 48) {
    const oldest = compiledModuleCache.keys().next();
    if (!oldest.done) compiledModuleCache.delete(oldest.value);
  }
  return mod;
}

/** 编译并缓存纯 SVG 自定义画面求值器。 */
export function compileCustomScene(jsSource: string): CompiledEvaluator {
  const cached = compiledCache.get(jsSource);
  if (cached) return cached;
  const mod = compileCustomSceneModule(jsSource, 'svg');
  const evaluator: CompiledEvaluator = (ctx) => {
    const raw = mod.renderFrame(ctx);
    if (typeof raw === 'string') return { svg: normalizeCustomSceneSvg(raw) };
    if (raw && typeof raw === 'object' && 'svg' in raw && typeof raw.svg === 'string') {
      const elements = 'elements' in raw ? parseCustomSceneElementBoxes(raw.elements) : undefined;
      return {
        svg: normalizeCustomSceneSvg(raw.svg),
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
    fonts: FILM_FONT_STACKS,
    theme: filmTheme(ctx.theme),
    props: Object.freeze({ ...ctx.props }),
    mediaSources: Object.freeze({ ...(ctx.mediaSources ?? {}) }),
    asset: ctx.asset ?? buildInlineAssetUrl,
    motion: ctx.motion ?? MOTION_TOOLKIT,
    audio: ctx.audio ?? createAudioReactive(undefined, 0, timeSec),
    rand: ctx.rand ?? createDeterministicRng('linetest-scene'),
    icon: ctx.icon ?? renderVectorIconSvg,
    icons: ctx.icons ?? VECTOR_ICON_NAMES,
  });
}

/** 对已转译的 SVG 自定义画面模块按帧求值，自动注入确定性 timeSec、asset、motion、rand 与内置图标助手。 */
export function evaluateCustomScene(jsSource: string, ctx: CustomSceneContext): CustomSceneResult {
  return compileCustomScene(jsSource)(freezeCustomSceneContext(ctx));
}

/** 若自定义画面模块导出了纯函数 `measureElements(ctx)`，则同步求值并返回有效子元素包围盒。 */
export function evaluateCustomSceneElements(
  jsSource: string,
  ctx: CustomSceneContext,
  runtime: CustomSceneRuntime = 'canvas2d',
): CustomSceneElementBox[] | undefined {
  const mod = compileCustomSceneModule(jsSource, runtime);
  if (!mod.measureElements) return undefined;
  return parseCustomSceneElementBoxes(mod.measureElements(freezeCustomSceneContext(ctx)));
}
