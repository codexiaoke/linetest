import type { AssetRecord } from '@linetest/contracts';
import { expect, it, vi } from 'vitest';
import { AssetCache } from '../asset-cache';
import { pcm16Peaks } from '../waveform-peaks';

const asset: AssetRecord = {
  id: 'image',
  kind: 'image',
  sha256: '0'.repeat(64),
  location: { kind: 'archived', path: 'assets/sample.png' },
  licenseStatus: 'owned',
};
it('相同指纹共用在途读取，换指纹、移除登记或切换作品都重新取原件', async () => {
  const read = vi.fn(async () => ({ mimeType: 'image/png', bytes: Uint8Array.of(1, 2, 3) }));
  const cache = new AssetCache(read);
  const old = cache.get(asset);
  const [a, b] = await Promise.all([
    old.blob(),
    cache.get({ ...asset, licenseStatus: 'licensed' }).blob(),
  ]);
  expect(a).toBe(b);
  expect(read).toHaveBeenCalledTimes(1);
  const changed = { ...asset, sha256: '1'.repeat(64) };
  cache.retain([changed]);
  expect(cache.get(changed)).not.toBe(old);
  await cache.get(changed).blob();
  cache.retain([]);
  await cache.get(changed).blob();
  await new AssetCache(read).get(changed).blob();
  expect(read).toHaveBeenCalledTimes(4);
});
it('WAV 双声道任一声道的真实峰值均可见，静音段保留零', () => {
  const bytes = new ArrayBuffer(44 + 256);
  const d = new DataView(bytes);
  d.setUint32(0, 0x52494646);
  d.setUint32(8, 0x57415645);
  d.setUint32(12, 0x666d7420);
  d.setUint32(16, 16, true);
  d.setUint16(20, 1, true);
  d.setUint16(22, 2, true);
  d.setUint32(24, 8000, true);
  d.setUint16(32, 4, true);
  d.setUint16(34, 16, true);
  d.setUint32(36, 0x64617461);
  d.setUint32(40, 256, true);
  d.setInt16(46, 8000, true);
  d.setInt16(48, -16000, true);
  expect(pcm16Peaks(bytes)).toEqual({
    peaks: [0.5, 1, ...Array(62).fill(0)],
    durationSeconds: 64 / 8000,
  });
  d.setUint16(20, 3, true);
  expect(pcm16Peaks(bytes)).toBeUndefined();
});
