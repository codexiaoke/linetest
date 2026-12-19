import { mix, sampleSpring } from './math-sampling.js';
/** 弹入的弹簧刚度、阻尼和质量。 */
export interface SpringPopOptions {
  readonly stiffness?: number;
  readonly damping?: number;
  readonly mass?: number;
}

/** 物理参数逐项覆盖预设，默认使用轻微回弹的 snappy。 */
export interface SpringConfig extends SpringPopOptions {
  readonly preset?: SpringPreset;
}

/** 指定时长时将自然落定时间缩放到该秒数，映射区间允许反向。 */
export interface SpringOptions extends SpringConfig {
  readonly durationSec?: number;
  readonly from?: number;
  readonly to?: number;
}

// 固定质量与刚度，阻尼比分别为 1、0.8、0.5，首峰过冲约为 0%、1.52%、16.3%。
const PRESETS = {
  gentle: { stiffness: 100, damping: 20, mass: 1 },
  snappy: { stiffness: 100, damping: 16, mass: 1 },
  bouncy: { stiffness: 100, damping: 10, mass: 1 },
};

/** 名称从预设表推导，避免声明和参数分叉。 */
export type SpringPreset = keyof typeof PRESETS;

// (1+x)exp(-x) = 0.005 的正根向上取整，临界阻尼的误差从此不超过行程的 0.5%。
const CRITICAL_SETTLE = 7.43013;

function oscillator(config: SpringConfig) {
  const preset = config.preset ?? 'snappy';
  if (!Object.hasOwn(PRESETS, preset)) throw new RangeError('未知弹簧预设');
  const { stiffness, damping, mass } = { ...PRESETS[preset], ...config };
  if (![stiffness, damping, mass].every((n) => Number.isFinite(n) && n > 0)) {
    throw new RangeError('弹簧刚度、阻尼与质量必须是有限正数');
  }
  const decay = damping / (2 * mass);
  const omega2 = stiffness / mass;
  const delta = omega2 - decay ** 2;
  if (delta > 0) {
    const frequency = Math.sqrt(delta);
    // 正弦与余弦的合成振幅给出永久误差上界。近临界时再用 |sin(x)| ≤ |x| 收紧。
    const bound = Math.min(CRITICAL_SETTLE, Math.log(200 * Math.hypot(1, decay / frequency)));
    return {
      settle: bound / decay,
      error: (t: number) =>
        Math.exp(-decay * t) *
        (Math.cos(frequency * t) + (decay / frequency) * Math.sin(frequency * t)),
    };
  }
  // 过阻尼用两个衰减指数，避免双曲函数溢出。慢根用有理化形式避免相减消去。
  if (delta === 0) {
    return {
      settle: CRITICAL_SETTLE / decay,
      error: (t: number) => Math.exp(-decay * t) * (1 + decay * t),
    };
  }
  const gap = 2 * Math.sqrt(-delta);
  const slow = omega2 / (decay + gap / 2);
  return {
    settle: Math.min(CRITICAL_SETTLE, Math.log(200 * (1 + slow / gap))) / slow,
    error: (t: number) => Math.exp(-slow * t) * (1 - (slow / gap) * Math.expm1(-gap * t)),
  };
}

/** 返回误差包络进入行程 ±0.5% 且之后不再超出的保守秒数，避免把第一次穿越终点当作落定。 */
export function measureSpring(config: SpringConfig = {}): number {
  return oscillator(config).settle;
}

/** 历史模板按毫秒采样，只有第二参是起始秒数时才使用新曲线。 */
export function spring(elapsedMs: number, options?: SpringPopOptions): number;
export function spring(timeSec: number, startSec: number, options?: SpringOptions): number;
export function spring(
  time: number,
  start?: number | SpringPopOptions,
  options: SpringOptions = {},
): number {
  if (typeof start !== 'number') return sampleSpring(time, start);
  const { from = 0, to = 1, durationSec } = options;
  const { settle, error } = oscillator(options);
  if (durationSec !== undefined && (!Number.isFinite(durationSec) || durationSec < 0)) {
    throw new RangeError('弹簧时长必须是非负有限秒数');
  }
  if (time < start) return from;
  // 十进制秒相加可能比同一时间轴位置多一个浮点舍入误差（如 0.1 + 0.2）。
  if (durationSec !== undefined && time + Number.EPSILON * Math.abs(time) >= start + durationSec)
    return to;
  const elapsed = time - start;
  return mix(
    from,
    to,
    1 - error(durationSec === undefined ? elapsed : (elapsed / durationSec) * settle),
  );
}
