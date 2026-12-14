import { createHash } from 'node:crypto';
import { SFX_PRESET_CATALOG, TICKS_PER_SECOND, type SfxPresetId } from '@linetest/contracts';

const SAMPLE_RATE = 48_000;

/** 构造标准 16-bit 单声道 PCM RIFF/WAVE 缓冲区，与 wav.ts 及导出混音管线格式一致。 */
function encodeMonoPcm16Wav(samples: Float32Array): Buffer {
  const dataSize = samples.length * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(SAMPLE_RATE, 24);
  buf.writeUInt32LE(SAMPLE_RATE * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    buf.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  return buf;
}

/** 确定性伪随机噪声发生器（LCG），确保同一音效在不同机器上合成逐字节一致。 */
function makeNoise(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x80000000 - 1;
  };
}

// 延迟发声的触点也从零起振，避免在音效内部截出阶跃。
function strike(age: number, decay: number, attack = 0.001) {
  return age <= 0 ? 0 : Math.min(1, age / attack) * Math.exp(-age * decay);
}

const TAU = 2 * Math.PI;

/**
 * 根据内置音效预设 ID 确定性合成 16-bit 48kHz PCM WAV，零外部依赖。
 * 电平统一按人声旁白配音（约 -16 LUFS）留出安全动态余量：转场气流类（whoosh/swoosh）峰值克制在约 -16 dBFS 以下，
 * 点缀提示音与拟物音效峰值克制在约 -10 dBFS 以下，避免盖过解说人声。
 */
export function synthesizeSfxPreset(sfxId: SfxPresetId) {
  const meta = SFX_PRESET_CATALOG.find((entry) => entry.id === sfxId);
  if (!meta) throw new Error('未知内置音效预设：' + sfxId);

  const durationSec = meta.durationTicks / TICKS_PER_SECOND;
  const count = Math.max(1, Math.round(durationSec * SAMPLE_RATE));
  const out = new Float32Array(count);
  const rand = makeNoise(sfxId.split('').reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 7));
  let lp = 0;
  let lp2 = 0;
  let phase = 0;
  let phase2 = 0;

  for (let i = 0; i < count; i++) {
    const t = i / SAMPLE_RATE;
    const u = i / count;
    const fadeEdge = Math.min(1, i / 120) * Math.min(1, (count - 1 - i) / 240);
    let sample = 0;

    switch (sfxId) {
      case 'pop': {
        const freq = 260 + 540 * Math.pow(u, 0.55);
        phase += (2 * Math.PI * freq) / SAMPLE_RATE;
        const env = Math.exp(-t * 24) * Math.sin(Math.min(1, u * 12) * Math.PI * 0.5);
        sample = (Math.sin(phase) * 0.8 + Math.sin(phase * 2) * 0.2) * env * 0.24;
        break;
      }
      case 'whoosh': {
        const n = rand();
        const cutoff = 0.04 + 0.16 * Math.sin(u * Math.PI);
        lp += cutoff * (n - lp);
        lp2 += cutoff * 0.7 * (lp - lp2);
        const env = Math.pow(Math.sin(u * Math.PI), 1.6);
        sample = (lp - lp2 * 0.65) * env * 0.22;
        break;
      }
      case 'ding': {
        const env = Math.exp(-t * 6.5);
        const shimmer = Math.exp(-t * 14);
        sample =
          (Math.sin(2 * Math.PI * 1046.5 * t) * 0.58 +
            Math.sin(2 * Math.PI * 2093 * t) * 0.28 * shimmer +
            Math.sin(2 * Math.PI * 3139.5 * t) * 0.14 * shimmer) *
          env *
          0.22;
        break;
      }
      case 'check': {
        const first = t < 0.11 ? Math.sin(2 * Math.PI * 659.25 * t) * Math.exp(-t * 24) * 0.16 : 0;
        const t2 = Math.max(0, t - 0.075);
        const second =
          t >= 0.075
            ? (Math.sin(2 * Math.PI * 987.77 * t2) * 0.7 +
                Math.sin(2 * Math.PI * 1975.53 * t2) * 0.25) *
              Math.exp(-t2 * 15) *
              0.18
            : 0;
        sample = first + second;
        break;
      }
      case 'type': {
        const click = rand() * Math.exp(-t * 140) * 0.16;
        const body = Math.sin(2 * Math.PI * 1350 * t) * Math.exp(-t * 75) * 0.14;
        sample = click + body;
        break;
      }
      case 'click': {
        // 微动开关按下后短暂静止，弹起时音高略高、力度较轻。两次触点共用固定种子的噪声。
        const release = t >= 0.055;
        const dt = release ? t - 0.055 : t;
        const snap = rand() * Math.exp(-dt * 235) * 0.17;
        const body = Math.sin(2 * Math.PI * (release ? 2450 : 1720) * dt) * Math.exp(-dt * 155);
        sample = (snap + body * 0.16) * (release ? 0.46 : 1.15);
        break;
      }
      case 'swoosh': {
        const n = rand();
        lp += 0.24 * (n - lp);
        const hp = n - lp;
        const env = Math.pow(Math.sin(u * Math.PI), 1.3);
        const sweep = Math.sin(2 * Math.PI * (620 + 680 * u) * t) * 0.12;
        sample = (hp * 0.45 + sweep) * env * 0.18;
        break;
      }
      case 'stamp': {
        const freq = 150 * Math.exp(-t * 18) + 46;
        phase += (2 * Math.PI * freq) / SAMPLE_RATE;
        const thud = Math.sin(phase) * Math.exp(-t * 20) * 0.18;
        const snap = rand() * Math.exp(-t * 95) * 0.08;
        sample = thud + snap;
        break;
      }
      case 'chime': {
        const notes = [523.25, 659.25, 783.99, 1046.5];
        let acc = 0;
        for (let k = 0; k < notes.length; k++) {
          const onset = k * 0.065;
          if (t < onset) continue;
          const dt = t - onset;
          const f = notes[k] ?? 523.25;
          acc +=
            (Math.sin(2 * Math.PI * f * dt) * 0.75 + Math.sin(2 * Math.PI * f * 2 * dt) * 0.25) *
            Math.exp(-dt * 4.6);
        }
        phase2 += 1;
        sample = acc * 0.09 + phase2 * 0;
        break;
      }
      case 'marker': {
        // 笔尖起落时阻尼较大，中段提速。两个低通之差模拟纸纹摩擦的频带。
        const speed = Math.sin(Math.PI * u);
        lp += (0.17 + 0.34 * speed) * (rand() - lp);
        lp2 += (0.04 + 0.13 * speed) * (lp - lp2);
        const grain = 0.76 + 0.15 * Math.sin(103 * t) + 0.09 * Math.sin(367 * t);
        phase += (TAU * (780 + 550 * speed + 32 * grain)) / SAMPLE_RATE;
        sample = (0.23 * (lp - lp2) + 0.018 * Math.sin(phase)) * grain * Math.sqrt(speed);
        break;
      }
      case 'paper_flip': {
        const bend = Math.sin(Math.PI * u);
        lp += (0.12 + 0.31 * bend) * (rand() - lp);
        lp2 += 0.038 * (lp - lp2);
        const rustle = 0.14 * bend ** 3 + 0.22 * strike(t - 0.022, 48);
        const fall = t - 0.194;
        const tap = 0.1 * Math.sin(TAU * 176 * fall) + 0.18 * lp;
        sample = (lp - lp2) * rustle + tap * strike(fall, 47);
        break;
      }
      case 'impact': {
        phase += (TAU * (38 + 82 * Math.exp(-16 * t))) / SAMPLE_RATE;
        lp += 0.32 * (rand() - lp);
        const body = Math.sin(phase) + 0.27 * Math.sin(2 * phase) * Math.exp(-9 * t);
        sample = 0.21 * body * strike(t, 6, 0.006) + 0.13 * lp * strike(t, 86);
        break;
      }
      case 'riser': {
        const lift = u * u;
        lp += (0.025 + 0.38 * lift) * (rand() - lp);
        lp2 += 0.06 * (lp - lp2);
        phase += (TAU * (147 + 294 * lift)) / SAMPLE_RATE;
        const chord =
          Math.sin(phase) + 0.62 * Math.sin(phase * 1.5) + 0.32 * Math.sin(phase * 2.03);
        sample = (0.14 * (lp - lp2) + 0.038 * chord) * lift * Math.min(1, (1 - u) * 16);
        break;
      }
      case 'alert': {
        const age = t % 0.21;
        const tone = TAU * (t < 0.21 ? 587.33 : 783.99) * age;
        const env = strike(age, 9, 0.009) * Math.min(1, Math.max(0, (0.16 - age) / 0.04));
        sample = (0.16 * Math.sin(tone) + 0.028 * Math.sin(tone * 2)) * env;
        break;
      }
      case 'glitch': {
        // 每块单独起落，交替采样保持的粗颗粒、方波谐音和静默。
        const block = Math.floor(u * 8);
        const age = t - block * 0.03;
        const hz = [740, 370, 0, 1180, 296, 0, 554, 220][block] ?? 0;
        if (i % (5 + block * 2) === 0) lp = rand();
        if (hz) {
          const tone = TAU * hz * age;
          const gate = strike(age, 42) * Math.min(1, (0.03 - age) / 0.003);
          sample = (0.06 * Math.sin(tone) + 0.02 * Math.sin(3 * tone) + 0.11 * lp) * gate;
        }
        break;
      }
      case 'bubble': {
        phase += (TAU * (410 + 340 * (1 - Math.exp(-60 * t)))) / SAMPLE_RATE;
        const age = Math.max(0, t - 0.062);
        phase2 += (TAU * (1120 - 380 * Math.exp(-58 * age))) / SAMPLE_RATE;
        sample =
          0.19 * Math.sin(phase) * strike(t, 38, 0.004) +
          0.15 * Math.sin(phase2) * strike(age, 28, 0.004);
        break;
      }
      case 'shutter': {
        const n = rand();
        lp += 0.34 * (n - lp);
        const open = strike(t, 102) + 0.45 * strike(t - 0.016, 170);
        const close = strike(t - 0.079, 74) + 0.38 * strike(t - 0.093, 155);
        const spring = Math.sin(TAU * 1860 * t) + 0.58 * Math.sin(TAU * 2920 * t);
        sample =
          open * (0.14 * (n - lp) + 0.056 * spring) +
          close * (0.21 * lp + 0.09 * Math.sin(TAU * 483 * t));
        break;
      }
    }
    out[i] = sample * fadeEdge;
  }

  const wav = encodeMonoPcm16Wav(out);
  const sha256 = createHash('sha256').update(wav).digest('hex');
  return { meta, wav, durationTicks: meta.durationTicks, sha256 };
}
