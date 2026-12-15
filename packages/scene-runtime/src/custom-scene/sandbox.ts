/** 场景沙箱中暴露的只读数学对象，显式阻断 Math.random 以保证纯帧确定性。 */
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
    throw new Error('自定义画面禁止使用 Math.random，请改用基于帧号的确定性计算');
  },
});

/** 仅开放纯数据对象方法，剥离原型链读取、属性定义与描述符反射接口。 */
export const SAFE_OBJECT = Object.freeze({
  assign: Object.assign,
  create: Object.create,
  entries: Object.entries,
  freeze: Object.freeze,
  fromEntries: Object.fromEntries,
  hasOwn: Object.hasOwn,
  is: Object.is,
  isExtensible: Object.isExtensible,
  isFrozen: Object.isFrozen,
  isSealed: Object.isSealed,
  keys: Object.keys,
  values: Object.values,
});

const MAX_FLOAT32_ELEMENTS = 65_536;
const HostFloat32Array = Float32Array;
// 在模块加载期捕获宿主 Function，后续永久锁定原型 constructor 后仍可编译已核验的画面模块。
const HostFunction = Function;

/** 允许 Three.js 几何体按安全上限构造顶点数组，防止堆外大数组撑爆进程内存。 */
export function SafeFloat32Array(
  input: number | ArrayLike<number> | Iterable<number>,
): Float32Array {
  if (typeof input === 'number') {
    if (!Number.isInteger(input) || input < 0 || input > MAX_FLOAT32_ELEMENTS) {
      throw new Error('自定义画面浮点数组超出安全上限');
    }
    return new HostFloat32Array(input);
  }
  const items = Array.from(input);
  if (items.length > MAX_FLOAT32_ELEMENTS) {
    throw new Error('自定义画面浮点数组超出安全上限');
  }
  return new HostFloat32Array(items);
}

const FUNCTION_PROTOTYPES: readonly object[] = [
  Function.prototype,
  Object.getPrototypeOf(async () => {}) as object,
  Object.getPrototypeOf(function* () {}) as object,
  Object.getPrototypeOf(async function* () {}) as object,
];

let functionConstructorsLocked = false;

/**
 * 永久关闭全部函数原型上的 `.constructor` 反射通道，使主进程、渲染窗、离屏窗与预审线程一致。
 * 宿主代码只应直接引用语言内置语法，不应通过 `fn.constructor(...)` 动态构造脚本。
 */
export function lockCustomSceneFunctionConstructors(): void {
  if (functionConstructorsLocked) return;
  for (const proto of FUNCTION_PROTOTYPES) {
    const desc = Object.getOwnPropertyDescriptor(proto, 'constructor');
    if (desc && !desc.configurable) continue;
    Object.defineProperty(proto, 'constructor', {
      value: undefined,
      configurable: false,
      writable: false,
    });
  }
  functionConstructorsLocked = true;
}

/** 同步调用场景代码期间临时阻断 `.constructor` 反射，兼容未全局锁定的测试环境。 */
export function withLockedFunctionConstructors<T>(run: () => T): T {
  if (functionConstructorsLocked) return run();
  const saved: Array<{ proto: object; desc: PropertyDescriptor }> = [];
  try {
    for (const proto of FUNCTION_PROTOTYPES) {
      const desc = Object.getOwnPropertyDescriptor(proto, 'constructor');
      if (!desc || !desc.configurable) continue;
      saved.push({ proto, desc });
      Object.defineProperty(proto, 'constructor', {
        value: undefined,
        configurable: true,
        writable: false,
      });
    }
    return run();
  } finally {
    for (const { proto, desc } of saved) {
      Object.defineProperty(proto, 'constructor', desc);
    }
  }
}

/** 可选注入的隔离执行器工厂（如 Node 主进程使用 vm 新上下文且禁字符串代码生成）。 */
export type CustomSceneFactory = (
  params: readonly string[],
  values: readonly unknown[],
  body: string,
) => () => unknown;

let customFactory: CustomSceneFactory | undefined;

/** 允许主进程安装更强隔离的执行器，同时保持 scene-runtime 零 Node 依赖。 */
export function setCustomSceneFactory(factory: CustomSceneFactory | undefined): void {
  customFactory = factory;
}

/** 构造词法屏蔽参数后的模块工厂，优先走宿主注入的隔离执行器。 */
export function createCustomSceneFactory(
  params: readonly string[],
  values: readonly unknown[],
  body: string,
): () => unknown {
  if (customFactory) return customFactory(params, values, body);
  const compiled = new HostFunction(...params, body) as (...args: readonly unknown[]) => unknown;
  return () => withLockedFunctionConstructors(() => compiled(...values));
}
