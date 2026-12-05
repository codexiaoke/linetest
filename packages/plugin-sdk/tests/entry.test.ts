import { expect, it } from 'vitest';
import { AssetRecordSchema } from '../src/index.js';
it('插件入口沿用作品素材登记校验', () =>
  expect(AssetRecordSchema.safeParse({ id: 'missing-hash' }).success).toBe(false));
