const rate = 48000;
const tau = Math.PI * 2;
const { min, max, sin, exp, abs } = Math;
type Curve = (t: number, u: number) => number;
type Wave = 'felt' | 'glass' | 'chip' | 'wood' | 'pluck' | 'reed' | 'bell';
const envelope = (t: number, a: number, r: number) => (1 - exp(-t / a)) * exp(-t / r);

/** 所有声部写到本条音效自己的缓冲区，随机相位、滤波器和延时线均不跨预设。时间单位为秒。 */
export class Voices {
  private readonly samples: Float32Array;
  constructor(
    length: number,
    private readonly noise: () => number,
  ) {
    this.samples = new Float32Array(length);
  }
  layer(at: number, duration: number, fn: Curve) {
    const n = Math.round(rate * duration);
    const start = Math.round(rate * at);
    for (let i = 0; i < n && i + start < this.samples.length; i++) {
      const fade = min(1, i / 16, (n - i - 1) / min(600, n / 6));
      this.samples[i + start] = (this.samples[i + start] ?? 0) + fade * fn(i / rate, i / n);
    }
  }
  /** 分别指定每个共振模态的频率倍数、相对振幅、衰减时间，能表现非整数泛音。 */
  ring(at: number, hz: number, modes: readonly [number, number, number][], attack = 0.001) {
    for (const [ratio, v, length] of modes)
      this.layer(
        at,
        length * 8,
        (t) => v * envelope(t, attack, length) * sin(tau * ratio * hz * t),
      );
  }
  /** 带通噪声模拟气流、摩擦与撞击。限制带宽和中心频率，防止高频反馈发散。 */
  air(
    at: number,
    duration: number,
    vol: number,
    filter: { hz: (u: number) => number; shape: Curve; width?: number },
  ) {
    let b1 = 0,
      b2 = 0;
    const width = filter.width ?? 0.76;
    this.layer(at, duration, (t, u) => {
      const w = 2 * sin((Math.PI * min(7600, max(60, filter.hz(u)))) / rate);
      const hi = this.noise() - b1 - width * b2;
      b2 += w * hi;
      b1 += w * b2;
      return vol * b2 * Math.sqrt(width / w) * filter.shape(t, u);
    });
  }
  tap(at: number, hz: number, decay = 0.017, vol = 0.4) {
    this.ring(
      at,
      hz,
      [
        [1, vol, decay],
        [2.61, vol * 0.42, decay * 0.38],
        [4.17, vol * 0.19, decay * 0.18],
      ],
      0.00055,
    );
    this.air(at, decay * 3, vol * 0.6, {
      hz: (u) => min(hz * 5, 5500) * (1 - 0.58 * u),
      shape: (t) => envelope(t, 0.00025, decay * 0.26),
    });
  }
  /** 频率逐样本积分，常速滑音、弹簧颤音与断续扫描均保持相位连续。 */
  glide(
    at: number,
    duration: number,
    range: [number, number],
    mod: { wobble?: number; speed?: number; gate?: number; gain?: number; power?: number } = {},
  ) {
    let p = 0;
    this.layer(at, duration, (t, u) => {
      const hz = range[0] * (range[1] / range[0]) ** (u ** (mod.power ?? 1));
      p += (tau * hz * (1 + (mod.wobble ?? 0) * sin(tau * (mod.speed ?? 6) * t) * (1 - u))) / rate;
      const pulse = mod.gate ? (0.5 + 0.5 * sin(tau * mod.gate * t)) ** 2 : 1;
      return (
        (mod.gain ?? 0.31) *
        pulse *
        (sin(p) + 0.21 * sin(2 * p) + 0.07 * sin(3 * p)) *
        sin(Math.PI * u) ** 0.7
      );
    });
  }
  /** 声部以相对时刻编排，零音高表示休止，用于提示、旋律或连续机械触点。 */
  notes(wave: Wave, step: number, notes: number[], at = 0) {
    notes.forEach((f, i) => {
      if (!f) return;
      const s = at + i * step;
      switch (wave) {
        case 'felt':
          return this.ring(
            s,
            f,
            [
              [1, 0.55, 0.084],
              [2, 0.09, 0.04],
            ],
            0.008,
          );
        case 'glass':
          return this.ring(
            s,
            f,
            [
              [1, 0.36, 0.18],
              [1.004, 0.21, 0.162],
              [2.73, 0.12, 0.07],
              [4.15, 0.05, 0.04],
            ],
            0.002,
          );
        case 'chip':
          return this.ring(s, f, [
            [1, 0.3, 0.043],
            [3, 0.087, 0.036],
            [5, 0.05, 0.031],
            [7, 0.034, 0.019],
          ]);
        case 'wood':
          return this.tap(s, f, 0.036);
        case 'pluck':
          return this.ring(s, f, [
            [1, 0.45, 0.11],
            [2, 0.21, 0.072],
            [3, 0.1, 0.032],
            [5, 0.05, 0.02],
          ]);
        case 'reed':
          return this.glide(s, step * 1.25, [f * 0.93, f], { wobble: 0.054, speed: 16 });
        case 'bell':
          return this.ring(s, f, [
            [1, 0.31, 0.34],
            [2.01, 0.16, 0.19],
            [2.42, 0.11, 0.14],
            [4.43, 0.09, 0.08],
          ]);
      }
    });
  }
  /** 气流、扫频与低频主体共用运动落点，两侧速度由落点比例决定。 */
  pass(at: number, duration: number, band: [number, number], peak = 0.53) {
    const arc = (u: number) => (u < peak ? u / peak : (1 - u) / (1 - peak));
    this.air(at, duration, 0.5, {
      hz: (u) => band[0] + (band[1] - band[0]) * arc(u) ** 2,
      shape: (_, u) => arc(u) ** 1.8,
    });
    this.air(at, duration, 0.27, {
      hz: (u) => band[0] * 0.62 + band[1] * 0.17 * (1 - u),
      shape: (_, u) => arc(u) ** 1.1,
      width: 0.52,
    });
    this.glide(at, duration, [band[0] * 0.67, band[0] * 0.28], { gain: 0.095 });
  }
  hit(at: number, hz: number, length: number, grit = 0.53) {
    this.layer(at, length, (t) => {
      const phase = tau * (hz * t + 1.84 * (1 - exp(-t / 0.135)) + 3.48 * (1 - exp(-t / 0.021)));
      return (
        envelope(t, 0.0018, length / 5) *
        (1.2 * sin(phase) + 0.48 * sin(2 * phase) + 0.26 * sin(3 * phase))
      );
    });
    this.air(at, length, grit, {
      hz: (u) => hz * 2 + 850 * exp(-u * 19),
      shape: (t) => envelope(t, 0.002, length * 0.12),
    });
    this.tap(at, hz * 5, 0.041, grit);
  }
  /** 短延时反射模拟空间，先移除直流再整体归一化，避免突然截断和盖住人声。 */
  render(level: number, room: number) {
    const x = this.samples;
    if (room > 0)
      for (const [delay, feedback] of [
        [0.0173, 0.27],
        [0.0297, 0.47],
        [0.0411, 0.58],
        [0.0571, 0.54],
        [0.0727, 0.51],
      ] as const) {
        const n = Math.round(rate * delay);
        const line = new Float32Array(n);
        let lp = 0;
        for (let i = 0; i < x.length; i++) {
          const v = x[i] ?? 0;
          lp += 0.42 * ((line[i % n] ?? 0) - lp);
          line[i % n] = v + feedback * lp;
          x[i] = v + lp * room;
        }
      }
    let peak = 0,
      dc = 0;
    for (let i = 0; i < x.length; i++) {
      const v = x[i] ?? 0;
      dc += 0.002 * (v - dc);
      const sample = Math.tanh(v - dc) * min(1, i / 120, (x.length - 1 - i) / 1200);
      x[i] = sample;
      peak = max(peak, abs(sample));
    }
    if (!peak) throw new Error('音效没有有效采样');
    return x.map((sample) => (sample * level) / peak);
  }
}
