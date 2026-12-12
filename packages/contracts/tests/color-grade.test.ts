import { expect, it } from 'vitest';
import { COLOR_GRADE_PRESETS, ColorGradePresetIdSchema, EffectSpecSchema } from '../src/index.js';

const grade = {
  id: 'grade',
  range: { startTick: 0, endTick: 60000 },
  kind: 'color_grade',
  preset: 'coastal_film',
};

it('调色目录与作品契约使用同一组稳定 ID', () => {
  const ids = ['coastal_film', 'golden_hour', 'fuji_fresh', 'cinematic_teal', 'night_glow'];
  expect(COLOR_GRADE_PRESETS.map(({ id }) => id)).toEqual(ids);
  expect(ColorGradePresetIdSchema.options).toEqual(ids);
  for (const preset of ids)
    expect(EffectSpecSchema.parse({ ...grade, preset })).toEqual({ ...grade, preset });
  for (const invalid of [{ preset: 'unknown' }, { preset: undefined }, { tint: [0, 0, 0] }])
    expect(EffectSpecSchema.safeParse({ ...grade, ...invalid }).success).toBe(false);
});

it('海边及夜景预设保留各自曝光并收轻边缘暗角', () => {
  expect(COLOR_GRADE_PRESETS.map(({ exposure, vignette }) => [exposure, vignette])).toEqual([
    [0.12, 0.04],
    [0.09, 0.12],
    [0.12, 0.03],
    [0, 0.2],
    [-0.02, 0.08],
  ]);
});

it.each([
  ['intensity', 0, 1],
  ['exposure', -0.5, 0.5],
  ['contrast', -0.4, 0.4],
  ['saturation', -0.6, 0.6],
  ['temperature', -0.5, 0.5],
  ['vignette', 0, 0.75],
] as const)('%s 接受闭区间端点，拒绝越界与非有限数', (field, min, max) => {
  for (const value of [min, max])
    expect(EffectSpecSchema.safeParse({ ...grade, [field]: value }).success).toBe(true);
  for (const value of [min - 0.0001, max + 0.0001, NaN, Infinity, '0'])
    expect(EffectSpecSchema.safeParse({ ...grade, [field]: value }).success).toBe(false);
});
