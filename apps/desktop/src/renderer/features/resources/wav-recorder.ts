const WAV_HEADER_BYTES = 44;
const SAMPLE_BYTES = 2;

/** 将单声道采样块按录制顺序编码为 16 位 PCM WAV，幅值饱和到 [-1, 1]。采样率单位为 Hz。 */
export function encodeFloat32MonoToWav(
  samples: Float32Array | readonly Float32Array[],
  sampleRate: number,
): Uint8Array {
  const chunks = samples instanceof Float32Array ? [samples] : samples;
  const pcmBytes = chunks.reduce((total, chunk) => total + chunk.length * SAMPLE_BYTES, 0);
  const bytes = new Uint8Array(WAV_HEADER_BYTES + pcmBytes);
  const header = new DataView(bytes.buffer);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  header.setUint32(4, bytes.length - 8, true);
  bytes.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8); // WAVE / fmt
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, sampleRate, true);
  header.setUint32(28, sampleRate * SAMPLE_BYTES, true);
  header.setUint16(32, SAMPLE_BYTES, true);
  header.setUint16(34, 16, true);
  bytes.set([0x64, 0x61, 0x74, 0x61], 36); // data
  header.setUint32(40, pcmBytes, true);
  let offset = WAV_HEADER_BYTES;
  for (const chunk of chunks) {
    for (const value of chunk) {
      const clipped = Math.max(-1, Math.min(1, value));
      header.setInt16(offset, Math.round(clipped * (clipped < 0 ? 32768 : 32767)), true);
      offset += SAMPLE_BYTES;
    }
  }
  return bytes;
}

/** 将 WAV 字节转为主进程接收的 Base64；分段展开以避免长录音超过调用栈参数上限。 */
export function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)));
  }
  return btoa(parts.join(''));
}
