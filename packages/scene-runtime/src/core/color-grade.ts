import { COLOR_GRADE_PRESETS, type EffectSpec } from '@linetest/contracts';
import { clamp, mix } from '../motion/math-sampling.js';

/** SVG 的四行 RGBA 单位变换；零强度时合成器直接保留原图。 */
export const IDENTITY_COLOR_MATRIX = [
  1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0,
] as const;
const LUMA = [0.2126, 0.7152, 0.0722] as const;
const WARMTH = [0.32, 0.06, -0.32] as const;
const round4 = (value: number) => Math.round(value * 10000) / 10000 || 0;

/** 将已校验的调色参数折为 sRGB 颜色矩阵和暗角强度。帧间不累积，透明度恒等。 */
export function resolveColorGrade(effect: Extract<EffectSpec, { kind: 'color_grade' }>): {
  matrix: readonly number[];
  vignette: number;
} {
  const intensity = effect.intensity ?? 1;
  if (intensity === 0) return { matrix: IDENTITY_COLOR_MATRIX, vignette: 0 };
  const preset = COLOR_GRADE_PRESETS.find(({ id }) => id === effect.preset);
  if (!preset) throw new RangeError('未知电影调色预设');
  const exposure = 2 ** clamp(preset.exposure + (effect.exposure ?? 0), -0.5, 0.5);
  const contrast = 1 + clamp(preset.contrast + (effect.contrast ?? 0), -0.4, 0.4);
  const saturation = 1 + clamp(preset.saturation + (effect.saturation ?? 0), -0.6, 0.6);
  const temperature = clamp(preset.temperature + (effect.temperature ?? 0), -0.5, 0.5);
  const vignette = clamp(preset.vignette + (effect.vignette ?? 0), 0, 0.75);

  // 饱和度按亮度权重混色，对比度绕中灰缩放。每通道从暗部色偏过渡到高光色温。
  const matrix = preset.tint.flatMap((shadow, row) => {
    const gain = 1 + temperature * (WARMTH[row] ?? 0) - shadow;
    const coefficients = LUMA.map((weight, column) => {
      const identity = Number(column === row);
      const color = weight * (1 - saturation) + identity * saturation;
      return round4(mix(identity, color * exposure * contrast * gain, intensity));
    });
    return [...coefficients, 0, round4(intensity * (shadow + (1 - contrast) * 0.5 * gain))];
  });
  return { matrix: [...matrix, 0, 0, 0, 1, 0], vignette: round4(intensity * vignette) };
}
