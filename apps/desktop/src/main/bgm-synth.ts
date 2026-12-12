import { createHash } from 'node:crypto';
import { BGM_PRESET_CATALOG, TICKS_PER_SECOND, type BgmPresetId } from '@linetest/contracts';

const SAMPLE_RATE = 48_000;
const CHANNELS = 2;
const PEAK = 0.1; // -20 dBFS

/** 按圈数求正弦。固定在四分之一周期内用多项式算出振幅，避免平台三角函数的舍入差异。 */
function sine(turns: number) {
  let folded = turns - Math.floor(turns + 0.5);
  if (folded > 0.25) folded = 0.5 - folded;
  if (folded < -0.25) folded = -0.5 - folded;
  const x = folded * (2 * Math.PI);
  const square = x * x;
  return (
    x *
    (1 +
      square *
        (-1 / 6 +
          square * (1 / 120 + square * (-1 / 5040 + square * (1 / 362880 - square / 39916800)))))
  );
}

/** 节拍拍头与尾端的振幅和斜率都归零，循环接拍时不会截断波形。 */
function pulse(turns: number, attack: number) {
  const phase = turns - Math.floor(turns);
  const rise = Math.min(1, phase / attack);
  const tail = 1 - phase;
  return rise * rise * (3 - 2 * rise) * tail * tail * (3 - 2 * tail);
}

type StereoSample = readonly [left: number, right: number];

// 将整数格点散列成固定的带限近似噪声。取余后再插值，首尾共享同一格点与斜率。
function surfNoise(turns: number, cells: number) {
  const position = turns * cells;
  const cell = Math.floor(position);
  const fraction = position - cell;
  const blend = fraction * fraction * (3 - 2 * fraction);
  return surfGrain(cell % cells) * (1 - blend) + surfGrain((cell + 1) % cells) * blend;
}
function surfGrain(cell: number) {
  const hash = Math.imul(cell ^ 0x9e3779b9, 0x21f0aaad);
  return Math.imul(hash ^ (hash >>> 15), 0x735a2d97) / 0x80000000;
}

// 音高以整段循环内的圈数记谱。四个上声部固定指位，低音单列，换和弦时一起收音。
const F2 = 1397,
  G2 = 1568,
  A2 = 1760,
  C3 = 2093,
  D3 = 2349,
  E3 = 2637;
const G3 = 3136,
  A3 = 3520,
  B3 = 3951,
  C4 = 4186,
  D4 = 4699,
  E4 = 5274;
const F4 = 5588,
  G4 = 6272,
  A4 = 7040,
  B4 = 7902,
  C5 = 8372,
  D5 = 9397,
  E5 = 10548;

const COASTAL_PHRASES = [
  { root: C3, keys: [C4, E4, G4, B4], picks: [E4, G4, B4, G4, E5, B4, G4, E4] },
  { root: G2, keys: [B3, D4, E4, G4], picks: [D4, G4, B4, D5, B4, G4, E4, D4] },
  { root: A2, keys: [C4, E4, G4, A4], picks: [C4, E4, A4, C5, G4, E4, C5, A4] },
  { root: F2, keys: [A3, C4, E4, G4], picks: [A4, G4, E4, C4, G4, A4, E4, G4] },
] as const;
const PICK_BEATS = [0, 0.75, 1.5, 2.5, 4, 4.75, 6, 7.5, 8] as const;

// 六个四拍小节：Cmaj9、Am9、Dm9、G13、Em7、Fmaj7。顶声部以两拍长音接答。
const SUNSET_BARS = [
  { root: C3, keys: [B3, D4, E4, G4], melody: [G4, E4] },
  { root: A2, keys: [G3, B3, C4, E4], melody: [E4, B4] },
  { root: D3, keys: [A3, C4, E4, F4], melody: [A4, F4] },
  { root: G2, keys: [B3, D4, E4, F4], melody: [E4, D4] },
  { root: E3, keys: [G3, B3, D4, E4], melody: [G4, B4] },
  { root: F2, keys: [A3, C4, E4, A4], melody: [A4, G4] },
] as const;

function smoothRise(phase: number) {
  const x = Math.max(0, Math.min(1, phase));
  return x * x * (3 - 2 * x);
}

function heldNote(elapsed: number, duration: number, attack: number, release: number) {
  return smoothRise(elapsed / attack) * smoothRise((duration - elapsed) / release);
}

// 电钢左右交错摆位，共用基音与泛音；轻微失谐的副弦每 16 秒回到同一相位。
function electricPiano(u: number, pitches: readonly number[], overtone: number): StereoSample {
  let left = 0;
  let right = 0;
  for (const [i, pitch] of pitches.entries()) {
    const turns = u * pitch + 0.17 * i;
    const key = sine(turns) + overtone * (sine(2 * turns) + 0.32 * sine(3 * turns));
    const chorus = 0.18 * sine(turns + (i % 2 === 0 ? 3 : -4) * u + 0.13);
    left += i % 2 === 0 ? key + chorus : 0.55 * key;
    right += i % 2 === 0 ? 0.55 * key : key + chorus;
  }
  return [left, right];
}

// 底鼓每拍从同一相位起振。相位偏移先快后平，使敲击从较高的鼓皮音落到 54 Hz。
function kick(u: number, phase: number) {
  const tail = Math.max(0, 1 - phase / 0.52);
  return smoothRise(phase / 0.018) * tail ** 3 * sine(u * 864 - 1.8 * tail ** 3);
}

// 柔和压圆叠加声部的瞬时峰值，让长音在既定峰值下保有响度。
function softPeak(sample: number) {
  return sample / Math.sqrt(1 + sample * sample);
}

// 每个振荡器的系数是 16 秒内的整数圈数。包络也在整数圈或整拍处闭合。
const presets: Record<BgmPresetId, (position: number) => StereoSample> = {
  cosmic_pad(u) {
    const swell = 0.75 + 0.25 * sine(u * 2 + 0.25);
    const foundation = 0.42 * sine(u * 2093) + 0.33 * sine(u * 3136);
    const harmony = 0.24 * sine(u * 4186) + 0.17 * sine(u * 5274);
    const drift = 0.12 * (0.7 + 0.3 * sine(u)) * sine(u * 6272 + 0.1);
    const mid = (foundation + harmony) * swell;
    return [mid + drift, mid + 0.12 * sine(u * 6275 + 0.2)];
  },
  tech_pulse(u) {
    const beat = u * 32;
    const bass = pulse(beat, 0.055) * (0.7 * sine(u * 880) + 0.18 * sine(u * 1760));
    const steps = beat * 2;
    const pick = pulse(steps + 0.5, 0.08) * (0.17 * sine(u * 3520) + 0.05 * sine(u * 7040));
    const accent = pulse(beat / 2 + 0.5, 0.07) * 0.13 * sine(u * 5274);
    return [bass + pick + accent * 0.35, bass + pick * 0.45 + accent];
  },
  minimal_focus(u) {
    const chord = (0.48 * sine(u * 2093) + 0.14 * sine(u * 3136)) * (0.63 + 0.37 * sine(u * 2));
    const bell = pulse(u * 4, 0.18) * 0.26 * sine(u * 5588);
    const answer = pulse(u * 4 + 0.5, 0.21) * 0.19 * sine(u * 8372);
    return [chord + bell + answer * 0.3, chord + bell * 0.4 + answer];
  },
  documentary_bass(u) {
    const beat = u * 16;
    const root = 0.54 * sine(u * 587) + 0.3 * sine(u * 1175) + 0.08 * sine(u * 2350);
    const bass = (0.45 + 0.55 * pulse(beat, 0.16)) * root;
    const answer = pulse(beat / 2 + 0.5, 0.21) * 0.16 * sine(u * 785);
    const space = 0.05 * (0.65 + 0.35 * sine(u * 4)) * sine(u * 2349 + 0.1);
    return [bass + answer + space, bass + answer - space];
  },
  coastal_breeze(u) {
    const beat = u * 32;
    const chord = COASTAL_PHRASES[Math.floor(beat / 8)] ?? COASTAL_PHRASES[0];
    const phraseBeat = beat % 8;
    const phase = beat % 1;
    const sustain = heldNote(phraseBeat, 8, 0.23, 0.22);
    const [left, right] = electricPiano(u, chord.keys, 0.14);
    const pad = sustain * 0.4;
    const bass =
      sustain *
      (0.34 + 0.58 * pulse(beat, 0.045)) *
      (sine(u * chord.root) + 0.18 * sine(2 * u * chord.root));

    const pickIndex = PICK_BEATS.findIndex((end) => end > phraseBeat) - 1;
    const start = PICK_BEATS[pickIndex] ?? 0;
    const duration = (PICK_BEATS[pickIndex + 1] ?? 8) - start;
    const age = phraseBeat - start;
    const tone = u * (chord.picks[pickIndex] ?? chord.picks[0]);
    const wood = 1 / (1 + 5 * age);
    const pluck =
      0.64 *
      heldNote(age, duration, 0.013, 0.12) *
      wood *
      (sine(tone) + wood * (0.36 * sine(2 * tone) + 0.19 * sine(3 * tone)));

    const drum = (Math.floor(beat) % 2 === 0 ? 1.25 : 1.14) * kick(u, phase);
    const pickup = phraseBeat >= 7.5 ? 0.31 * kick(u, (phraseBeat - 7.5) * 1.2) : 0;
    const shaker = 0.24 * pulse(beat + 0.5, 0.029) ** 6;
    const shakerPan = 0.22 * sine(u * 4);
    const mid = bass + drum + pickup;
    return [
      softPeak(mid + pad * left + 0.76 * pluck + shaker * (1 + shakerPan) * surfNoise(u, 61357)),
      softPeak(mid + pad * right + pluck + shaker * (1 - shakerPan) * surfNoise(u + 0.002, 61357)),
    ];
  },
  sunset_lofi(u) {
    const beat = u * 24;
    const bar = SUNSET_BARS[Math.floor(beat / 4)] ?? SUNSET_BARS[0];
    const barBeat = beat % 4;
    const phase = beat % 1;
    const sustain = heldNote(barBeat, 4, 0.055, 0.13);
    const strike = 1 / (1 + 2.4 * barBeat);
    const [left, right] = electricPiano(u, bar.keys, 0.12 + 0.26 * strike);
    const keys = sustain * (0.36 + 0.24 * strike);
    const tremolo = 0.07 * sine(19 * u);
    const bass = (0.19 + 0.68 * pulse(beat, 0.045)) * sustain * sine(u * bar.root);
    const lead = u * bar.melody[barBeat < 2 ? 0 : 1] + 0.025 * sine(67 * u);
    const melody = 0.37 * heldNote(beat % 2, 2, 0.23, 0.29) * (sine(lead) + 0.12 * sine(2 * lead));
    const drum = 1.35 * kick(u, phase);
    // 二、四拍的刷鼓略落后于底鼓，短促擦弦声之后留出长音的空间。
    const brush = 0.34 * pulse(beat / 2 + 0.488, 0.016) ** 18;
    const mid = bass + drum + melody;
    return [
      softPeak(mid + keys * (1 + tremolo) * left + brush * surfNoise(u, 37991)),
      softPeak(mid + keys * (1 - tremolo) * right + brush * surfNoise(u + 0.007, 37991)),
    ];
  },
  ocean_ambience(u) {
    // 两股浪先后在约 2 秒、10 秒破开。用不同浪宽与破浪强度错开浪头和退潮的泡沫。
    const first = u < 0.46;
    const phase = first ? u / 0.46 : (u - 0.46) / 0.54;
    const tide = (first ? 1 : 0.83) * pulse(phase, first ? 0.29 : 0.22);
    const retreat = tide * smoothRise((phase - 0.15) / 0.27);
    const swell = (0.25 + 0.4 * tide) * surfNoise(u, 2087);
    const wash = (0.16 + 0.64 * tide) * surfNoise(u, 11287);
    const foam = retreat * (0.34 + 0.13 * surfNoise(u, 53));
    return [
      swell + wash + foam * surfNoise(u, 65981),
      swell +
        0.28 * wash +
        (0.12 + 0.46 * tide) * surfNoise(u + 0.0009, 11287) +
        foam * surfNoise(u + 0.013, 65981),
    ];
  },
};

/** 从素材零点按固定拍速生成半开区间 [0, durationTicks) 内的整数拍点；无固定拍速时省略。 */
export function bgmPresetBeatTicks(
  presetId: BgmPresetId,
  durationTicks: number,
):
  | {
      bpm: number;
      beatsPerBar: number;
      beats: number[];
    }
  | undefined {
  const meta = BGM_PRESET_CATALOG.find(({ id }) => id === presetId);
  if (!meta?.bpm || !meta.beatsPerBar) return undefined;
  if (!Number.isSafeInteger(durationTicks) || durationTicks < 0)
    throw new RangeError('底乐时长必须为非负整数刻度');
  const beatTicks = Math.round((60 / meta.bpm) * TICKS_PER_SECOND);
  const beats = Array.from(
    { length: Math.ceil(durationTicks / beatTicks) },
    (_, i) => i * beatTicks,
  );
  return { bpm: meta.bpm, beatsPerBar: meta.beatsPerBar, beats };
}

/** 合成固定 16 秒、48 kHz 立体声 PCM16 WAV。最后一个样本之后紧接下一周期的第一个样本。 */
export function synthesizeBgmPreset(presetId: BgmPresetId): {
  wav: Buffer;
  sha256: string;
  durationTicks: number;
  filename: string;
} {
  const meta = BGM_PRESET_CATALOG.find(({ id }) => id === presetId);
  if (!meta) throw new Error('未知内置底乐预设：' + presetId);
  const frameCount = (meta.durationTicks * SAMPLE_RATE) / TICKS_PER_SECOND;
  const render = presets[presetId];
  const mix = new Float64Array(frameCount * CHANNELS);
  let peak = 0;
  for (let frame = 0; frame < frameCount; frame++) {
    const [left, right] = render(frame / frameCount);
    mix[frame * CHANNELS] = left;
    mix[frame * CHANNELS + 1] = right;
    peak = Math.max(peak, Math.abs(left), Math.abs(right));
  }

  // 整轮统一缩放，保留每首曲子的起伏与立体声比例。
  const scale = (PEAK * 32767) / peak;
  const blockAlign = CHANNELS * 2;
  const dataSize = frameCount * blockAlign;
  const wav = Buffer.alloc(44 + dataSize);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + dataSize, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(CHANNELS, 22);
  wav.writeUInt32LE(SAMPLE_RATE, 24);
  wav.writeUInt32LE(SAMPLE_RATE * blockAlign, 28);
  wav.writeUInt16LE(blockAlign, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(dataSize, 40);
  for (const [i, sample] of mix.entries()) wav.writeInt16LE(Math.round(sample * scale), 44 + i * 2);
  const sha256 = createHash('sha256').update(wav).digest('hex');
  return { wav, sha256, durationTicks: meta.durationTicks, filename: 'bgm-' + presetId + '.wav' };
}
