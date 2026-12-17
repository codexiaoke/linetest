/** 场景运行时暴露的只读数学对象，仅阻断 Math.random 以保证纯帧确定性。 */
export const SAFE_MATH = Object.freeze({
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
    throw new Error('自定义画面禁止使用 Math.random，请改用 ctx.rand 或基于帧号的确定性计算');
  },
});

/** 可选注入的隔离执行器工厂（如 Node 主进程使用带超时保护的独立 vm 上下文）。 */
export type CustomSceneFactory = (
  params: readonly string[],
  values: readonly unknown[],
  body: string,
) => () => unknown;

let customFactory: CustomSceneFactory | undefined;

/** 允许主进程安装带超时保护的执行器，同时保持 scene-runtime 零 Node 依赖。 */
export function setCustomSceneFactory(factory: CustomSceneFactory | undefined): void {
  customFactory = factory;
}

/** 构造词法屏蔽非确定性时间/环境参数后的模块工厂。 */
export function createCustomSceneFactory(
  params: readonly string[],
  values: readonly unknown[],
  body: string,
): () => unknown {
  if (customFactory) return customFactory(params, values, body);
  const compiled = new Function(...params, body) as (...args: readonly unknown[]) => unknown;
  return () => compiled(...values);
}
