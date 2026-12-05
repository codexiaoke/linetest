import { expect, it } from 'vitest';
import { PrimitiveSceneSchema } from '../src/index.js';
it('画面入口接收空原语场景', () =>
  expect(
    PrimitiveSceneSchema.parse({ kind: 'primitive_scene', objects: [], actions: [] }),
  ).toHaveProperty('objects', []));
