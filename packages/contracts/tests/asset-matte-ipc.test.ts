import { expect, it } from 'vitest';
import { AssetMatteRequestSchema } from '../src/index.js';

it('抠像窄桥只接受素材 ID、非负整数帧号、模式与可选档位', () => {
  const input = { assetId: 'a', frameIndex: 0, matte: 'mask' };
  expect(AssetMatteRequestSchema.parse(input)).toEqual(input);
  expect(
    AssetMatteRequestSchema.safeParse({ ...input, matte: 'foreground', matteQuality: 'fast' })
      .success,
  ).toBe(true);
  for (const delta of [
    { assetId: '' },
    { frameIndex: -1 },
    { frameIndex: 0.3 },
    { matte: 'raw' },
    { matteQuality: 'bad' },
    { path: '../image.png' },
  ]) {
    expect(AssetMatteRequestSchema.safeParse({ ...input, ...delta }).success).toBe(false);
  }
});
