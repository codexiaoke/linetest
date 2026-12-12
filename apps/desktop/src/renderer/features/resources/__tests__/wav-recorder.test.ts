import { expect, it } from 'vitest';
import { bytesToBase64, encodeFloat32MonoToWav } from '../../../shared/media/wav-recorder';

it('录制块依次写入带 RIFF/WAVE 头的单声道 PCM，裁剪越界幅值', () => {
  const bytes = encodeFloat32MonoToWav(
    [new Float32Array([-1.5, -0.5, 0]), new Float32Array([0.5, 1.5])],
    48_000,
  );
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = new TextDecoder();
  expect(bytes.length).toBe(54);
  expect(text.decode(bytes.slice(0, 4))).toBe('RIFF');
  expect(header.getUint32(4, true)).toBe(46);
  expect(text.decode(bytes.slice(8, 16))).toBe('WAVEfmt ');
  expect(header.getUint32(16, true)).toBe(16);
  expect(header.getUint16(20, true)).toBe(1);
  expect(header.getUint16(22, true)).toBe(1);
  expect(header.getUint32(24, true)).toBe(48_000);
  expect(header.getUint32(28, true)).toBe(96_000);
  expect(header.getUint16(32, true)).toBe(2);
  expect(header.getUint16(34, true)).toBe(16);
  expect(text.decode(bytes.slice(36, 40))).toBe('data');
  expect(header.getUint32(40, true)).toBe(10);
  expect(Array.from({ length: 5 }, (_, i) => header.getInt16(44 + 2 * i, true))).toEqual([
    -32768, -16384, 0, 16384, 32767,
  ]);
});

it('跨多个转换块的 WAV 可经 Base64 无损往返', () => {
  const samples = new Float32Array(40_000).fill(0.375);
  const bytes = encodeFloat32MonoToWav(samples, 44_100);
  const decoded = Uint8Array.from(atob(bytesToBase64(bytes)), (char) => char.charCodeAt(0));
  expect(decoded).toEqual(bytes);
});
