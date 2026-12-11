import { createHash } from 'node:crypto';
import { BGM_PRESET_CATALOG, TICKS_PER_SECOND, type BgmPresetId } from '@linetest/contracts';

const SAMPLE_RATE = 48_000;
const CHANNELS = 2;
const COASTAL_ARPEGGIO = [4186, 5274, 6272, 7902] as const;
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
    const note = COASTAL_ARPEGGIO[Math.floor(beat) % 4] ?? COASTAL_ARPEGGIO[0];
    const pick = pulse(beat, 0.03) * (0.48 * sine(u * note) + 0.13 * sine(u * note * 2));
    const bass = pulse(beat, 0.06) * 0.42 * sine(u * 1046);
    const answer = pulse(beat + 0.5, 0.055) * 0.14 * sine(u * 6272 + 0.12);
    return [bass + pick + answer * 0.45, bass + pick * 0.78 + answer];
  },
  sunset_lofi(u) {
    const beat = u * 24;
    // 每小节交替 Cmaj7 与 Am7，换和弦时键音包络已收至零。
    const isMinor = Math.floor(beat / 4) % 2 === 1;
    const root = isMinor ? 1760 : 2093;
    const keys = pulse(beat, 0.045);
    const mid = keys * (0.5 * sine(u * root) + 0.22 * sine(u * (isMinor ? 4186 : 5274)));
    const upper =
      keys * (0.15 * sine(u * (isMinor ? 5274 : 6272)) + 0.12 * sine(u * (isMinor ? 6272 : 7902)));
    const kick = pulse(beat, 0.025) ** 4 * 0.52 * sine(u * 880);
    return [kick + mid + upper * 0.55, kick + mid * 0.84 + upper];
  },
  ocean_ambience(u) {
    const tide = 0.53 - 0.39 * sine(u * 2 + 0.25);
    const wash = 0.52 * surfNoise(u, 1423) + 0.24 * surfNoise(u, 5879);
    const foam = 0.18 * surfNoise(u, 18713);
    return [tide * (wash + foam), tide * (wash + 0.18 * surfNoise(u + 0.013, 18713))];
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
