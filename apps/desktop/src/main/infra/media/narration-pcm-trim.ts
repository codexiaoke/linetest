import { TICKS_PER_SECOND, type NarrationWord } from '@linetest/contracts';
import { joinNarrationPcm, narrationPcm } from './wav.js';

const WINDOW_MS = 10;
const MIN_SPEECH_PEAK = 600;
const SILENCE_RMS_THRESHOLD = 320;
const MAX_LEADING_SILENCE_MS = 40;
const TARGET_LEADING_SILENCE_MS = 25;
const MAX_TRAILING_SILENCE_MS = 80;
const TARGET_TRAILING_SILENCE_MS = 50;
const MAX_INTERNAL_PAUSE_MS = 220;
const TARGET_INTERNAL_PAUSE_MS = 140;
const CROSSFADE_MS = 10;

interface FrameSpan {
  readonly start: number;
  readonly end: number;
}

interface KeptSegment {
  readonly srcStart: number;
  readonly srcEnd: number;
  readonly dstStart: number;
}

function measureWindowEnergy(
  samples: Buffer,
  start: number,
  end: number,
  channels: number,
): { peak: number; rms: number } {
  let peak = 0;
  let sumSq = 0;
  let sampleCount = 0;
  for (let f = start; f < end; f++) {
    for (let c = 0; c < channels; c++) {
      const val = samples.readInt16LE((f * channels + c) * 2);
      const abs = Math.abs(val);
      if (abs > peak) peak = abs;
      sumSq += val * val;
      sampleCount++;
    }
  }
  return { peak, rms: sampleCount > 0 ? Math.sqrt(sumSq / sampleCount) : 0 };
}

function windowSpeechFlags(
  samples: Buffer,
  frames: number,
  channels: number,
  winFrames: number,
): { peak: number; speech: boolean[] } {
  const count = Math.ceil(frames / winFrames);
  const speech = new Array<boolean>(count).fill(false);
  let peak = 0;
  for (let w = 0; w < count; w++) {
    const start = w * winFrames;
    const end = Math.min(frames, start + winFrames);
    const energy = measureWindowEnergy(samples, start, end, channels);
    if (energy.peak > peak) peak = energy.peak;
    speech[w] = energy.rms >= SILENCE_RMS_THRESHOLD;
  }
  return { peak, speech };
}

function collectKeptSpans(
  speech: readonly boolean[],
  frames: number,
  sampleRate: number,
  winFrames: number,
): FrameSpan[] {
  const firstSpeech = speech.indexOf(true);
  const lastSpeech = speech.lastIndexOf(true);
  if (firstSpeech < 0 || lastSpeech < 0) return [];
  const msToFrames = (ms: number) => Math.round((sampleRate * ms) / 1000);
  const leadFrames = firstSpeech * winFrames;
  const clipStart =
    leadFrames > msToFrames(MAX_LEADING_SILENCE_MS)
      ? Math.max(0, leadFrames - msToFrames(TARGET_LEADING_SILENCE_MS))
      : 0;
  const speechEnd = Math.min(frames, (lastSpeech + 1) * winFrames);
  const tailFrames = frames - speechEnd;
  const clipEnd =
    tailFrames > msToFrames(MAX_TRAILING_SILENCE_MS)
      ? Math.min(frames, speechEnd + msToFrames(TARGET_TRAILING_SILENCE_MS))
      : frames;

  const maxPauseWin = Math.ceil(MAX_INTERNAL_PAUSE_MS / WINDOW_MS);
  const keepHalfPauseFrames = Math.round(msToFrames(TARGET_INTERNAL_PAUSE_MS) / 2);
  const spans: FrameSpan[] = [];
  let segStart = clipStart;
  let w = firstSpeech;
  while (w <= lastSpeech) {
    if (speech[w]) {
      w++;
      continue;
    }
    const pauseStart = w;
    while (w <= lastSpeech && !speech[w]) w++;
    if (w - pauseStart <= maxPauseWin) continue;
    const cutStart = Math.min(clipEnd, pauseStart * winFrames + keepHalfPauseFrames);
    const cutEnd = Math.max(cutStart, w * winFrames - keepHalfPauseFrames);
    if (cutEnd > cutStart) {
      if (cutStart > segStart) spans.push({ start: segStart, end: cutStart });
      segStart = cutEnd;
    }
  }
  if (clipEnd > segStart) spans.push({ start: segStart, end: clipEnd });
  return spans;
}

function stitchSpansWithCrossfade(input: {
  samples: Buffer;
  spans: readonly FrameSpan[];
  channels: number;
  blockAlign: number;
  fadeFrames: number;
}): { out: Buffer; segments: KeptSegment[]; totalFrames: number } {
  const { samples, spans, channels, blockAlign, fadeFrames } = input;
  const segments: KeptSegment[] = [];
  let totalFrames = 0;
  for (const span of spans) {
    segments.push({ srcStart: span.start, srcEnd: span.end, dstStart: totalFrames });
    totalFrames += span.end - span.start;
  }
  const out = Buffer.alloc(totalFrames * blockAlign);
  for (const [segIdx, seg] of segments.entries()) {
    const segFrames = seg.srcEnd - seg.srcStart;
    samples.copy(
      out,
      seg.dstStart * blockAlign,
      seg.srcStart * blockAlign,
      seg.srcEnd * blockAlign,
    );
    // 在内部停顿收紧接缝处做短线性交叉微淡变，消除样本阶跃产生的爆音。
    if (segIdx === 0 || fadeFrames <= 1) continue;
    const blend = Math.min(fadeFrames, segFrames, seg.dstStart);
    for (let f = 0; f < blend; f++) {
      const alpha = (f + 1) / (blend + 1);
      const dstFrame = seg.dstStart + f;
      for (let c = 0; c < channels; c++) {
        const byteOffset = (dstFrame * channels + c) * 2;
        const curr = out.readInt16LE(byteOffset);
        const prevOffset = ((dstFrame - 1) * channels + c) * 2;
        const prev = out.readInt16LE(prevOffset);
        out.writeInt16LE(Math.round(prev * (1 - alpha) + curr * alpha), byteOffset);
      }
    }
  }
  return { out, segments, totalFrames };
}

function mapSourceFrame(srcFrame: number, segments: readonly KeptSegment[], totalFrames: number) {
  for (const seg of segments) {
    if (srcFrame < seg.srcStart) return seg.dstStart;
    if (srcFrame <= seg.srcEnd) return seg.dstStart + (srcFrame - seg.srcStart);
  }
  return totalFrames;
}

function remapWords(
  words: readonly NarrationWord[],
  segments: readonly KeptSegment[],
  sampleRate: number,
  totalFrames: number,
): NarrationWord[] {
  if (!words.length) return [];
  const totalTicks = Math.max(1, Math.round((totalFrames * TICKS_PER_SECOND) / sampleRate));
  const toDstTick = (srcTick: number) => {
    const srcFrame = Math.round((srcTick * sampleRate) / TICKS_PER_SECOND);
    const dstFrame = mapSourceFrame(srcFrame, segments, totalFrames);
    return Math.round((dstFrame * TICKS_PER_SECOND) / sampleRate);
  };
  let cursor = 0;
  return words.map((word) => {
    const startTick = Math.min(totalTicks - 1, Math.max(cursor, toDstTick(word.startTick)));
    const endTick = Math.min(totalTicks, Math.max(startTick + 1, toDstTick(word.endTick)));
    cursor = endTick;
    return { ...word, startTick, endTick };
  });
}

/**
 * 为避免合成语音在逗号处停顿过久，仅将超过 0.22s 的句内静音收紧至约 0.14s，
 * 接缝做 10ms 线性交叉微淡变以防爆音。句尾静音超过 80ms 时保留 50ms。
 * 无语音能量的合成占位 WAV 原样返回，有原生词时间戳时同步映射到新采样位置。
 */
export function tightenNarrationWav(
  bytes: Buffer,
  words: readonly NarrationWord[] = [],
): { bytes: Buffer; pcm: ReturnType<typeof narrationPcm>; words: NarrationWord[] } {
  const pcm = narrationPcm(bytes);
  const winFrames = Math.max(1, Math.round((pcm.sampleRate * WINDOW_MS) / 1000));
  const { peak, speech } = windowSpeechFlags(pcm.samples, pcm.frames, pcm.channels, winFrames);
  if (peak < MIN_SPEECH_PEAK) return { bytes, pcm, words: [...words] };
  const spans = collectKeptSpans(speech, pcm.frames, pcm.sampleRate, winFrames);
  if (!spans.length) return { bytes, pcm, words: [...words] };
  const unchanged = spans.length === 1 && spans[0]?.start === 0 && spans[0]?.end === pcm.frames;
  if (unchanged) return { bytes, pcm, words: [...words] };
  const fadeFrames = Math.round((pcm.sampleRate * CROSSFADE_MS) / 1000);
  const { out, segments, totalFrames } = stitchSpansWithCrossfade({
    samples: pcm.samples,
    spans,
    channels: pcm.channels,
    blockAlign: pcm.blockAlign,
    fadeFrames,
  });
  if (totalFrames <= 0) return { bytes, pcm, words: [...words] };
  const nextWav = joinNarrationPcm([{ ...pcm, frames: totalFrames, samples: out }]);
  const nextPcm = narrationPcm(nextWav);
  return {
    bytes: nextWav,
    pcm: nextPcm,
    words: remapWords(words, segments, pcm.sampleRate, totalFrames),
  };
}
