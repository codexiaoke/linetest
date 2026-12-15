const BARS = 64;

function normalized(peaks: number[]) {
  const maximum = Math.max(...peaks);
  return maximum ? peaks.map((value) => value / maximum) : peaks;
}

/** 各声道取绝对峰值，静音不人为抬高。 */
export function audioPeaks(audio: AudioBuffer) {
  const peaks = Array<number>(BARS).fill(0);
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const samples = audio.getChannelData(channel);
    for (let i = 0; i < samples.length; i++) {
      const bar = Math.floor((i * BARS) / samples.length);
      peaks[bar] = Math.max(peaks[bar] ?? 0, Math.abs(samples[i] ?? 0));
    }
  }
  return { peaks: normalized(peaks), durationSeconds: audio.duration };
}

interface Pcm16Format {
  stride: number;
  sampleRate: number;
}

function isWavHeader(view: DataView): boolean {
  return (
    view.byteLength >= 12 && view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57415645
  );
}

function parsePcm16Format(view: DataView, start: number): Pcm16Format | undefined {
  if (view.getUint16(start, true) !== 1 || view.getUint16(start + 14, true) !== 16) return;
  const sampleRate = view.getUint32(start + 4, true);
  const stride = view.getUint16(start + 12, true);
  if (!sampleRate || !stride || stride !== 2 * view.getUint16(start + 2, true)) return;
  return { stride, sampleRate };
}

function framePeakAmplitude(view: DataView, offset: number, stride: number): number {
  let amplitude = 0;
  for (let ch = 0; ch < stride; ch += 2) {
    amplitude = Math.max(amplitude, Math.abs(view.getInt16(offset + ch, true)));
  }
  return amplitude;
}

function extractPcm16Data(
  view: DataView,
  chunk: { start: number; size: number },
  format: Pcm16Format,
) {
  const peaks = Array<number>(BARS).fill(0);
  const frames = Math.floor(chunk.size / format.stride);
  for (let frame = 0; frame < frames; frame++) {
    const bar = Math.floor((frame * BARS) / frames);
    const amp = framePeakAmplitude(view, chunk.start + frame * format.stride, format.stride);
    peaks[bar] = Math.max(peaks[bar] ?? 0, amp);
  }
  return { peaks: normalized(peaks), durationSeconds: frames / format.sampleRate };
}

/** 系统配音为交错的 PCM16 WAV，可直接取峰；其他编码交给浏览器媒体解码器。 */
export function pcm16Peaks(bytes: ArrayBuffer) {
  const view = new DataView(bytes);
  if (!isWavHeader(view)) return;
  let format: Pcm16Format | undefined;
  for (let i = 12; i + 8 <= view.byteLength;) {
    const tag = view.getUint32(i);
    const size = view.getUint32(i + 4, true);
    const start = i + 8;
    if (start + size > view.byteLength) return;
    if (tag === 0x666d7420 && size >= 16) {
      format = parsePcm16Format(view, start);
      if (!format) return;
    }
    if (tag === 0x64617461 && format && size >= format.stride) {
      return extractPcm16Data(view, { start, size }, format);
    }
    i = start + size + (size % 2);
  }
}
