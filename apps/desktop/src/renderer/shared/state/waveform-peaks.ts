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

/** 系统配音为交错的 PCM16 WAV，可直接取峰；其他编码交给浏览器媒体解码器。 */
export function pcm16Peaks(bytes: ArrayBuffer) {
  const view = new DataView(bytes);
  if (view.byteLength < 12 || view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645)
    return;
  let stride = 0,
    sampleRate = 0;
  for (let i = 12; i + 8 <= view.byteLength;) {
    const tag = view.getUint32(i),
      size = view.getUint32(i + 4, true),
      start = i + 8;
    if (start + size > view.byteLength) return;
    if (tag === 0x666d7420 && size >= 16) {
      if (view.getUint16(start, true) !== 1 || view.getUint16(start + 14, true) !== 16) return;
      sampleRate = view.getUint32(start + 4, true);
      stride = view.getUint16(start + 12, true);
      if (!sampleRate || !stride || stride !== 2 * view.getUint16(start + 2, true)) return;
    }
    if (tag === 0x64617461 && stride && size >= stride) {
      const peaks = Array<number>(BARS).fill(0);
      const frames = Math.floor(size / stride);
      for (let frame = 0; frame < frames; frame++) {
        const bar = Math.floor((frame * BARS) / frames);
        for (let ch = 0; ch < stride; ch += 2) {
          peaks[bar] = Math.max(
            peaks[bar] ?? 0,
            Math.abs(view.getInt16(start + frame * stride + ch, true)),
          );
        }
      }
      return { peaks: normalized(peaks), durationSeconds: frames / sampleRate };
    }
    i = start + size + (size % 2);
  }
}
