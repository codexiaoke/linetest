import { expect, it } from 'vitest';
import { refineFastMatteAlpha } from '../portrait-matte-refine.js';

function fillRect(
  rgba: Uint8ClampedArray,
  width: number,
  rect: { x0: number; x1: number; y0: number; y1: number },
  color: readonly [number, number, number],
) {
  for (let y = rect.y0; y < rect.y1; y++) {
    for (let x = rect.x0; x < rect.x1; x++) {
      const i = (y * width + x) * 4;
      rgba[i] = color[0];
      rgba[i + 1] = color[1];
      rgba[i + 2] = color[2];
      rgba[i + 3] = 255;
    }
  }
}

it('RGB 导向滤波能将低分辨率粗糙遮罩吸附到高分辨率真实色差边缘，消除外圈雾化光晕', () => {
  const width = 160;
  const height = 90;
  const rgba = new Uint8ClampedArray(width * height * 4);
  // 背景暖米色（亮度 ≈195），右侧前景浅蓝外套（亮度 ≈198）：等亮度但色相不同，检验三通道 RGB 协方差吸附。
  fillRect(rgba, width, { x0: 0, x1: width, y0: 0, y1: height }, [210, 192, 168]);
  fillRect(rgba, width, { x0: 80, x1: width, y0: 0, y1: height }, [186, 198, 232]);

  // 10× 低分辨率粗糙遮罩（等价于 1080p 下的 192×192）：纯双线性在 x=79/80 处是 0.45/0.55 的宽糊边。
  const cw = 16;
  const ch = 9;
  const coarse = new Float32Array(cw * ch);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      coarse[y * cw + x] = x >= 8 ? 1 : 0;
    }
  }

  const refined = refineFastMatteAlpha({
    rgba,
    width,
    height,
    coarseAlpha: coarse,
    coarseWidth: cw,
    coarseHeight: ch,
  });

  // 真实边界左侧仅 1px 的背景像素干净透明，右侧仅 1px 的前景像素完全不透明，实现 1px 级边缘吸附。
  expect(refined[45 * width + 79]).toBeLessThan(0.05);
  expect(refined[45 * width + 80]).toBeGreaterThan(0.95);

  // 即使粗糙遮罩向背景侧溢出半格雾边（x=7 处 0.45，双线性在 x=77 为 0.56），导向滤波也显著压制背景光晕。
  const spilled = Float32Array.from(coarse);
  for (let y = 0; y < ch; y++) spilled[y * cw + 7] = 0.45;
  const refinedSpilled = refineFastMatteAlpha({
    rgba,
    width,
    height,
    coarseAlpha: spilled,
    coarseWidth: cw,
    coarseHeight: ch,
  });
  expect(refinedSpilled[45 * width + 77]).toBeLessThan(0.25);
  expect(refinedSpilled[45 * width + 80]).toBeGreaterThan(0.95);

  // 纯单帧确定性：重复执行逐像素一致。
  const repeat = refineFastMatteAlpha({
    rgba,
    width,
    height,
    coarseAlpha: coarse,
    coarseWidth: cw,
    coarseHeight: ch,
  });
  expect(repeat).toEqual(refined);
});

it('纯色平坦画面与极小尺寸图像下保持数值稳定，不产生 NaN 或越界值', () => {
  const flatRgba = new Uint8ClampedArray(32 * 32 * 4);
  fillRect(flatRgba, 32, { x0: 0, x1: 32, y0: 0, y1: 32 }, [128, 128, 128]);
  const coarse = new Float32Array(16).fill(0.5);
  const flatOut = refineFastMatteAlpha({
    rgba: flatRgba,
    width: 32,
    height: 32,
    coarseAlpha: coarse,
    coarseWidth: 4,
    coarseHeight: 4,
  });
  expect(flatOut.every((v) => Number.isFinite(v) && v >= 0 && v <= 1)).toBe(true);

  const tinyRgba = new Uint8ClampedArray(2 * 2 * 4).fill(255);
  const tinyOut = refineFastMatteAlpha({
    rgba: tinyRgba,
    width: 2,
    height: 2,
    coarseAlpha: new Float32Array([0, 1, 0, 1]),
    coarseWidth: 2,
    coarseHeight: 2,
  });
  expect(tinyOut).toHaveLength(4);
  expect(tinyOut.every((v) => Number.isFinite(v) && v >= 0 && v <= 1)).toBe(true);
});
