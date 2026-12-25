/** 准备阶段从音轨一次性固化到快照的音频包络数据（固定采样率，纯帧确定）。 */
export interface PreparedAudioEnvelope {
  /** 每秒包络采样点数（通常为 60 Hz，与视频帧率解耦）。 */
  readonly sampleRateHz: number;
  /** 全频段归一化能量 [0, 1]，按作品绝对时间从 0 秒起排布。 */
  readonly full: readonly number[];
  /** 低频段（< 180 Hz）归一化能量 [0, 1]，适合驱动鼓点与节拍微动。 */
  readonly bass: readonly number[];
}

/** 驱动二阶阻尼谐振子的配置参数。 */
export interface DampedOscillatorOptions {
  /** 固有频率（Hz，默认 6.5，须为正数）。 */
  readonly hz?: number;
  /** 阻尼比（默认 0.62；< 1 轻微振铃，= 1 临界阻尼，> 1 过阻尼）。 */
  readonly damping?: number;
  /** 采样数组对应的起始秒数（默认 0）。 */
  readonly startSec?: number;
}

/** 注入自定义画面的只读声音响应接口，所有查询均由固化包络纯函数求值。 */
export interface SceneAudioReactive {
  /** 当前作品是否已准备音频包络；无音轨时返回 false，各查询安全返回 0。 */
  readonly available: boolean;
  /** 查询全频段或低频段能量 [0, 1]；省略 localSec 时默认取当前帧时刻。 */
  readonly energy: (band?: 'full' | 'bass', localSec?: number) => number;
  /** 查询音频驱动的二阶阻尼物理位移（有符号值，可轻微过冲与回弹）。 */
  readonly flex: (
    band?: 'full' | 'bass',
    options?: { readonly hz?: number; readonly damping?: number; readonly localSec?: number },
  ) => number;
}

function transfer(u: number, damping: number): readonly [number, number, number] {
  if (damping < 1) {
    const k = Math.sqrt(1 - damping * damping);
    const decay = Math.exp(-damping * u);
    const c = decay * Math.cos(k * u);
    const s = (decay * Math.sin(k * u)) / k;
    return [c + damping * s, s, c - damping * s];
  }
  if (damping === 1) {
    const e = Math.exp(-u);
    return [e + u * e, u * e, e - u * e];
  }
  const k = Math.sqrt(damping * damping - 1);
  const slow = Math.exp(-(damping - k) * u);
  const fast = Math.exp(-(damping + k) * u);
  const c = (slow + fast) / 2;
  const s = (slow - fast) / (2 * k);
  return [c + damping * s, s, c - damping * s];
}

function sampleLinear(values: readonly number[], sampleRateHz: number, elapsedSec: number): number {
  if (!values.length || sampleRateHz <= 0 || elapsedSec < 0) return 0;
  const pos = elapsedSec * sampleRateHz;
  const idx = Math.floor(pos);
  if (idx >= values.length - 1) return values[values.length - 1] ?? 0;
  const frac = pos - idx;
  const a = values[idx] ?? 0;
  const b = values[idx + 1] ?? a;
  return a + (b - a) * frac;
}

function advanceOscillator(
  samples: readonly number[],
  targetStep: number,
  stepU: number,
  damping: number,
): readonly [number, number] {
  const [aStep, bStep, dStep] = transfer(stepU, damping);
  let y = 0;
  let v = 0;
  for (let i = 0; i < targetStep; i++) {
    const x0 = samples[i] ?? 0;
    const x1 = samples[i + 1] ?? 0;
    const slope = (x1 - x0) / stepU;
    const base = x0 - 2 * damping * slope;
    const dy = y - base;
    const dv = v - slope;
    y = base + slope * stepU + aStep * dy + bStep * dv;
    v = slope - bStep * dy + dStep * dv;
  }
  return [y, v];
}

/**
 * 精确解析求解分段线性外力驱动的二阶阻尼谐振子 `y'' + 2ζω y' + ω² y = x(t)`。
 * 无论预览跳帧还是乱序导出，同一 `timeSec` 永远返回逐比特一致的物理响应。
 */
export function dampedOscillator(
  samples: readonly number[],
  sampleRateHz: number,
  timeSec: number,
  options?: DampedOscillatorOptions,
): number {
  const elapsed = timeSec - (options?.startSec ?? 0);
  if (!samples.length || !Number.isFinite(sampleRateHz) || sampleRateHz <= 0 || elapsed <= 0) {
    return 0;
  }
  const hz = Math.max(0.1, Math.min(60, options?.hz ?? 6.5));
  const damping = Math.max(0.05, Math.min(8, options?.damping ?? 0.62));
  const omega = 2 * Math.PI * hz;
  const dt = 1 / sampleRateHz;
  const stepU = omega * dt;
  const targetStep = Math.min(samples.length - 1, Math.floor(elapsed * sampleRateHz));
  const [y, v] = advanceOscillator(samples, targetStep, stepU, damping);
  const rem = Math.max(0, elapsed - targetStep * dt);
  const x0 = samples[targetStep] ?? 0;
  const x1 = samples[targetStep + 1] ?? 0;
  const slope = (x1 - x0) / stepU;
  const base = x0 - 2 * damping * slope;
  const u = omega * rem;
  const [aRem, bRem] = transfer(u, damping);
  return base + slope * u + aRem * (y - base) + bRem * (v - slope);
}

/** 构造绑定到指定片段起点的只读声音响应代理，无包络时安全回退为 0。 */
export function createAudioReactive(
  envelope: PreparedAudioEnvelope | undefined,
  clipStartSec: number,
  defaultLocalSec: number,
): SceneAudioReactive {
  if (!envelope || envelope.sampleRateHz <= 0 || !envelope.full.length) {
    return Object.freeze({
      available: false,
      energy: () => 0,
      flex: () => 0,
    });
  }
  const pick = (band: 'full' | 'bass' | undefined) =>
    band === 'bass' ? envelope.bass : envelope.full;
  const reactive: SceneAudioReactive = {
    available: true,
    energy: (band = 'full', localSec = defaultLocalSec) =>
      sampleLinear(pick(band), envelope.sampleRateHz, clipStartSec + localSec),
    flex: (band = 'full', options) =>
      dampedOscillator(
        pick(band),
        envelope.sampleRateHz,
        clipStartSec + (options?.localSec ?? defaultLocalSec),
        options,
      ),
  };
  return Object.freeze(reactive);
}
