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

// 八分音符格上的低音重音和每小节力度。调查段先收后紧，杂志段用切分与空拍让开解说。
const [Cmaj9, Am9, Dm9, G13, Em7, Fmaj7] = SUNSET_BARS;
const INVESTIGATION = {
  chords: [Am9, Am9, Dm9, Em7, Am9, Dm9, Em7, Em7],
  accents: [1, 0.35, 0.68, 0.46, 0.89, 0.34, 0.67, 0.47],
  dynamics: [0.72, 0.63, 0.78, 0.5, 0.84, 0.95, 1, 0.6],
};
const EDITORIAL = {
  chords: [Cmaj9, Am9, Dm9, G13, Cmaj9, Em7, Fmaj7, G13],
  accents: [1, 0, 0.47, 0.88, 0, 0.64, 0.82, 0.34],
  dynamics: [0.87, 0.7, 0.94, 0.62, 0.8, 0.88, 1, 0.72],
};

// 16 秒在 108 / 116 BPM 下都不是整数拍。保留真实拍速，末小节以短尾奏收音，
// 不把整段拉伸到整数拍。所有声部在循环边界都以零振幅、零斜率衔接。
function narrativeLoop(id: 'pulse_investigation' | 'editorial_groove') {
  const meta = BGM_PRESET_CATALOG.find((entry) => entry.id === id);
  if (!meta?.bpm) throw new Error('叙事底乐缺少拍速：' + id);
  const beats = (meta.bpm * meta.durationTicks) / (60 * TICKS_PER_SECOND);
  const mystery = id === 'pulse_investigation';
  const score = mystery ? INVESTIGATION : EDITORIAL;
  return (u: number): StereoSample => {
    const beat = u * beats;
    const bar = Math.floor(beat / 4);
    const local = beat % 4;
    const step = Math.floor(local * 2);
    const age = local - step / 2;
    const chord = score.chords[bar] ?? Cmaj9;
    const level =
      (score.dynamics[bar] ?? 1) * heldNote(local, Math.min(4, beats - bar * 4), 0.01, 0.18);

    // 拨弦先亮后暗。轻快段的弱拍跳高八度，调查段用同音反复和下方八度。
    const root = chord.root * (mystery ? 0.5 : 1);
    const note = u * root * (!mystery && step % 2 ? 2 : 1);
    const pluck = pulse(age * 2, 0.025) * (score.accents[step] ?? 0);
    const bass =
      pluck * (sine(note) + (0.42 * sine(2 * note) + 0.21 * sine(3 * note)) / (1 + 15 * age));
    const [left, right] = electricPiano(u, chord.keys, mystery ? 0.055 : 0.19);
    const keys = mystery
      ? 0.2 * heldNote(local, 4, 0.61, 0.25)
      : 0.39 * pulse((local + 1.5) / 2, 0.015) ** 2;

    const drum = (step < 2 || step === 4 ? 1 : 0.36) * kick(u, beat % 1);
    const backbeat = pulse((beat + 1) / 2, 0.006) ** 48;
    const rim = (mystery ? 0.12 : 0.27) * backbeat * (sine(u * 12624) + 0.5 * sine(u * 20019));
    const shaker = (step % 2 ? 0.23 : 0.095) * pulse(age * 2, 0.048) ** 6;
    const mid = 1.2 * bass + 0.82 * drum;
    // 先柔和限制短促鼓点，再施加小节力度，保留段落间的强弱变化。
    return [
      level * softPeak(2.65 * (mid + keys * left + rim + shaker * surfNoise(u, 109357))),
      level *
        softPeak(2.65 * (mid + keys * right + 0.64 * rim + shaker * surfNoise(u + 0.003, 112579))),
    ];
  };
}

// 持续声部以 16 秒内的整数圈数闭合，非整拍的乐句在循环边界收音。
const presets: Record<BgmPresetId, (position: number) => StereoSample> = {
  pulse_investigation: narrativeLoop('pulse_investigation'),
  editorial_groove: narrativeLoop('editorial_groove'),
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
  // 按每轮起点计算绝对拍位，避免非整数拍长累计舍入误差或跨轮偏离实际起音。
  const beatTicks = (60 * TICKS_PER_SECOND) / meta.bpm;
  const beats: number[] = [];
  for (let start = 0; start < durationTicks; start += meta.durationTicks) {
    const end = Math.min(durationTicks, start + meta.durationTicks);
    for (let i = 0; start + Math.round(i * beatTicks) < end; i++)
      beats.push(start + Math.round(i * beatTicks));
  }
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
