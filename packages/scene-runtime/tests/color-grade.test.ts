import { COLOR_GRADE_PRESETS, type EffectSpec } from '@linetest/contracts';
import { expect, it } from 'vitest';
import { resolveColorGrade } from '../src/core/color-grade.js';
import { composeFrame, evalFrame, prepareWorkScenes, renderFrameToHtml } from '../src/index.js';
import { clip, track, wide, timelineFor, workFor } from './fixtures.js';

const grade = {
  kind: 'color_grade',
  preset: 'coastal_film',
  id: 'grade',
  range: { startTick: 0, endTick: 60000 },
} as const;
const identity = [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0];

it('五套预设各有不同的非单位矩阵，透明度恒等，系数固定四位小数', () => {
  const matrices = COLOR_GRADE_PRESETS.map(({ id }) => {
    const { matrix, vignette } = resolveColorGrade({ ...grade, preset: id });
    expect(matrix).toHaveLength(20);
    for (const n of matrix) {
      expect(Number.isFinite(n)).toBe(true);
      expect(n).toBe(Number(n.toFixed(4)));
    }
    expect(matrix.slice(15)).toEqual([0, 0, 0, 1, 0]);
    expect(matrix).not.toEqual(identity);
    expect(vignette).toBeGreaterThan(0);
    return matrix.join(' ');
  });
  expect(new Set(matrices).size).toBe(5);
});

it('强度对矩阵与暗角同步插值，微调在插值前钳位', () => {
  const adjusted = {
    ...grade,
    contrast: 0.4,
    exposure: 0.5,
    temperature: 0.5,
    saturation: 0.6,
    vignette: 0.75,
  };
  const full = resolveColorGrade(adjusted);
  const half = resolveColorGrade({ ...adjusted, intensity: 0.5 });
  expect(full.matrix).not.toEqual(resolveColorGrade(grade).matrix);
  half.matrix.forEach((n, i) =>
    expect(n).toBeCloseTo(((full.matrix[i] ?? 0) + (identity[i] ?? 0)) / 2, 3),
  );
  expect(full.vignette).toBe(0.75);
  expect(half.vignette).toBe(0.375);
  expect(resolveColorGrade({ ...adjusted, intensity: 0 })).toEqual({
    matrix: identity,
    vignette: 0,
  });
});

async function prepare(effects: EffectSpec[]) {
  const work = workFor(
    track(
      'main',
      clip('shot', { kind: 'media', assetId: 'video', stream: 'visual' }, 0, 120000, { effects }),
    ),
  );
  return prepareWorkScenes(work, timelineFor(work));
}

it('素材帧在滤镜组内合成，暗角限于图层，乱序重复抽帧逐字节相同', async () => {
  const prepared = await prepare([grade]);
  const image =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jUX8AAAAASUVORK5CYII=';
  const input = { prepared, viewport: wide, mediaFrames: { video: { 0: image } } };
  const sample = (frameIndex: number) => composeFrame({ ...input, frameIndex }).html;
  const svg = sample(0);
  expect(svg).toContain(
    `color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="${resolveColorGrade(grade).matrix.join(' ')}"`,
  );
  expect(svg).toMatch(/<g filter="url\(#[^"]+cg\)">.*?<image /);
  expect(svg).toContain(image);
  expect(svg).toMatch(
    /<radialGradient id="[^"]+vg"[^>]*>.*?stop-opacity="0".*?stop-opacity="0\.04"/,
  );
  expect(svg).toMatch(
    /<g clip-path="url\(#[^"]+vbox\)"><rect [^>]*fill="url\(#[^"]+vg\)" pointer-events="none"/,
  );
  expect(sample(30)).not.toContain('feColorMatrix');
  sample(12);
  expect(sample(0)).toBe(svg);
  expect(renderFrameToHtml(evalFrame(prepared, 0, wide), input.mediaFrames)).toBe(svg);
  // 离屏合成仅归一化时间元数据，滤镜与预览使用同一份 SVG。
  const normalizeIds = (html: string) => html.replace(/lt[a-z0-9]+l(?=0|glow|dots|arrow)/g, 'lt');
  expect(
    normalizeIds(composeFrame({ ...input, frameIndex: 12, normalizeTimeMetadata: true }).html),
  ).toBe(normalizeIds(sample(12)));
});

it('零强度保留未调色的整层内容，跳过 SVG 滤镜和暗角', async () => {
  const render = async (effects: EffectSpec[]) =>
    renderFrameToHtml(evalFrame(await prepare(effects), 0, wide)).replace(
      /lt[a-z0-9]+l(?=0|glow|dots|arrow)/g,
      'lt',
    );
  expect(await render([{ ...grade, intensity: 0, vignette: 0.7 }])).toBe(await render([]));
});
