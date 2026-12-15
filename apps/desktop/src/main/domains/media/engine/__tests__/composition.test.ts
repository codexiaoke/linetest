import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { ShotCompositionSchema } from '@linetest/contracts';
import {
  compositionAssets,
  readCompositionAssets,
  CompositionAssetError,
} from '../composition-assets.js';
import { largestEmptyArea, frameBox } from '../../../../../offscreen/composition-boxes.js';

it('校验真实随包权重，单个损坏的模型给出可公开的明确错误', async () => {
  const original = fileURLToPath(
    new URL('../../../../../../resources/composition/', import.meta.url),
  );
  const bytes = await readCompositionAssets(original);
  expect(createHash('sha256').update(bytes.face).digest('hex')).toBe(compositionAssets.face[1]);
  const root = mkdtempSync(join(tmpdir(), 'lt-composition-'));
  try {
    for (const [file] of Object.values(compositionAssets))
      copyFileSync(join(original, file), join(root, file));
    writeFileSync(join(root, compositionAssets.text[0]), 'broken');
    await expect(readCompositionAssets(root)).rejects.toThrow(CompositionAssetError);
    await expect(readCompositionAssets(root)).rejects.toThrow('校验失败');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('反算补边并排除完全落在黑边的框，最大空白矩形避开所有占用格', () => {
  const project = frameBox(0, 140, 640, 360);
  expect(project(0, 0, 100, 80, 0.8)).toBeUndefined();
  const face = { x: 0, y: 0, width: 0.5, height: 1, confidence: 0.8 };
  expect(project(-20, 80, 320, 640, 0.8)).toEqual(face);
  expect(largestEmptyArea([face, { x: 0.8, y: 0.5, width: 0.2, height: 0.5 }])).toEqual({
    x: 0.5,
    y: 0,
    width: 0.28125,
    height: 1,
  });
  expect(largestEmptyArea([{ ...face, width: 1 }])).toBeNull();
  const data = { faces: [face], faceCount: 1, text: [], subjects: [], emptyArea: null };
  expect(ShotCompositionSchema.safeParse(data).success).toBe(true);
  expect(ShotCompositionSchema.safeParse({ ...data, faceCount: 2 }).success).toBe(false);
  expect(ShotCompositionSchema.safeParse({ ...data, faces: [{ ...face, x: 0.75 }] }).success).toBe(
    false,
  );
});
