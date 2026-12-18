/** 快速导向滤波的输入参数：全尺寸 RGBA 引导图与低分辨率人像前景概率图。 */
export interface FastMatteRefineInput {
  readonly rgba: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  readonly coarseAlpha: Float32Array;
  readonly coarseWidth: number;
  readonly coarseHeight: number;
}

interface RgbPlanes {
  readonly r: Float32Array;
  readonly g: Float32Array;
  readonly b: Float32Array;
}

interface GuidedCoeffs {
  readonly ar: Float32Array;
  readonly ag: Float32Array;
  readonly ab: Float32Array;
  readonly b: Float32Array;
}

const WORK_MAX_EDGE = 640;
/** 导向窗口半径按「工作分辨率 / 粗糙网格」倍率自适应，1080p 下 192×192 精确对应半径 7。 */
const COARSENESS_RADIUS_FACTOR = 2.1;
const MAX_GUIDED_RADIUS = 24;
const REGULARIZATION_EPS = 1e-4;
const HAZE_LOW = 0.12;
const HAZE_SPAN = 0.76;

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function f32At(arr: Float32Array, index: number): number {
  return arr[index] ?? 0;
}

function u8At(arr: Uint8ClampedArray, index: number): number {
  return arr[index] ?? 0;
}

function boxHorizontal(src: Float32Array, width: number, height: number, radius: number) {
  const dst = new Float32Array(src.length);
  const inv = 1 / (2 * radius + 1);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let dx = -radius; dx <= radius; dx++) {
      sum += src[row + Math.max(0, Math.min(width - 1, dx))] ?? 0;
    }
    for (let x = 0; x < width; x++) {
      dst[row + x] = sum * inv;
      const addX = Math.min(width - 1, x + radius + 1);
      const subX = Math.max(0, x - radius);
      sum += (src[row + addX] ?? 0) - (src[row + subX] ?? 0);
    }
  }
  return dst;
}

function boxVertical(src: Float32Array, width: number, height: number, radius: number) {
  const dst = new Float32Array(src.length);
  const inv = 1 / (2 * radius + 1);
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let dy = -radius; dy <= radius; dy++) {
      sum += src[Math.max(0, Math.min(height - 1, dy)) * width + x] ?? 0;
    }
    for (let y = 0; y < height; y++) {
      dst[y * width + x] = sum * inv;
      const addY = Math.min(height - 1, y + radius + 1);
      const subY = Math.max(0, y - radius);
      sum += (src[addY * width + x] ?? 0) - (src[subY * width + x] ?? 0);
    }
  }
  return dst;
}

/** O(N) 可分离滑动盒式均值滤波，边界采用最近像素复制。 */
function boxMean(src: Float32Array, width: number, height: number, radius: number): Float32Array {
  return boxVertical(boxHorizontal(src, width, height, radius), width, height, radius);
}

function multiplyPlanes(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = (a[i] ?? 0) * (b[i] ?? 0);
  return out;
}

/** 按半像素中心双线性重采样单通道概率图。 */
function sampleBilinear(
  src: Float32Array,
  size: { readonly sw: number; readonly sh: number; readonly dw: number; readonly dh: number },
): Float32Array {
  const { sw, sh, dw, dh } = size;
  const dst = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    const sy = Math.max(0, Math.min(sh - 1, ((y + 0.5) * sh) / dh - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(y0 + 1, sh - 1);
    const dy = sy - y0;
    const t0 = y0 * sw;
    const t1 = y1 * sw;
    for (let x = 0; x < dw; x++) {
      const sx = Math.max(0, Math.min(sw - 1, ((x + 0.5) * sw) / dw - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(x0 + 1, sw - 1);
      const dx = sx - x0;
      const a = (src[t0 + x0] ?? 0) * (1 - dx) + (src[t0 + x1] ?? 0) * dx;
      const b = (src[t1 + x0] ?? 0) * (1 - dx) + (src[t1 + x1] ?? 0) * dx;
      dst[y * dw + x] = a * (1 - dy) + b * dy;
    }
  }
  return dst;
}

interface PixelBox {
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
}

function averageBlockRgb(rgba: Uint8ClampedArray, width: number, box: PixelBox) {
  let sr = 0;
  let sg = 0;
  let sb = 0;
  for (let fy = box.y0; fy < box.y1; fy++) {
    for (let fx = box.x0; fx < box.x1; fx++) {
      const offset = (fy * width + fx) * 4;
      sr += u8At(rgba, offset);
      sg += u8At(rgba, offset + 1);
      sb += u8At(rgba, offset + 2);
    }
  }
  const scale = 1 / (255 * (box.y1 - box.y0) * (box.x1 - box.x0));
  return { r: sr * scale, g: sg * scale, b: sb * scale };
}

/** 区域均值降采样构造三通道 RGB 引导平面，避免最近邻采样的锯齿混叠。 */
function downsampleGuideRgb(
  rgba: Uint8ClampedArray,
  dims: { readonly w: number; readonly h: number; readonly dw: number; readonly dh: number },
): RgbPlanes {
  const { w, h, dw, dh } = dims;
  const r = new Float32Array(dw * dh);
  const g = new Float32Array(dw * dh);
  const b = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    const y0 = Math.floor((y * h) / dh);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / dh));
    for (let x = 0; x < dw; x++) {
      const x0 = Math.floor((x * w) / dw);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / dw));
      const avg = averageBlockRgb(rgba, w, { x0, x1, y0, y1 });
      const idx = y * dw + x;
      r[idx] = avg.r;
      g[idx] = avg.g;
      b[idx] = avg.b;
    }
  }
  return { r, g, b };
}

/** 逐像素求解 3×3 对称正定协方差线性系统，使遮罩在亮度接近但色相不同的衣物边缘也能精准吸附。 */
function solveRgbGuidedCoeffs(
  guide: RgbPlanes,
  alpha: Float32Array,
  dims: { readonly width: number; readonly height: number; readonly radius: number },
): GuidedCoeffs {
  const { width: w, height: h, radius: rad } = dims;
  const mR = boxMean(guide.r, w, h, rad);
  const mG = boxMean(guide.g, w, h, rad);
  const mB = boxMean(guide.b, w, h, rad);
  const mP = boxMean(alpha, w, h, rad);
  const mRP = boxMean(multiplyPlanes(guide.r, alpha), w, h, rad);
  const mGP = boxMean(multiplyPlanes(guide.g, alpha), w, h, rad);
  const mBP = boxMean(multiplyPlanes(guide.b, alpha), w, h, rad);
  const mRR = boxMean(multiplyPlanes(guide.r, guide.r), w, h, rad);
  const mRG = boxMean(multiplyPlanes(guide.r, guide.g), w, h, rad);
  const mRB = boxMean(multiplyPlanes(guide.r, guide.b), w, h, rad);
  const mGG = boxMean(multiplyPlanes(guide.g, guide.g), w, h, rad);
  const mGB = boxMean(multiplyPlanes(guide.g, guide.b), w, h, rad);
  const mBB = boxMean(multiplyPlanes(guide.b, guide.b), w, h, rad);
  const n = w * h;
  const ar = new Float32Array(n);
  const ag = new Float32Array(n);
  const ab = new Float32Array(n);
  const b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const mr = f32At(mR, i);
    const mg = f32At(mG, i);
    const mb = f32At(mB, i);
    const mp = f32At(mP, i);
    const rr = f32At(mRR, i) - mr * mr + REGULARIZATION_EPS;
    const rg = f32At(mRG, i) - mr * mg;
    const rb = f32At(mRB, i) - mr * mb;
    const gg = f32At(mGG, i) - mg * mg + REGULARIZATION_EPS;
    const gb = f32At(mGB, i) - mg * mb;
    const bb = f32At(mBB, i) - mb * mb + REGULARIZATION_EPS;
    const cr = f32At(mRP, i) - mr * mp;
    const cg = f32At(mGP, i) - mg * mp;
    const cb = f32At(mBP, i) - mb * mp;
    const c00 = gg * bb - gb * gb;
    const c01 = -(rg * bb - gb * rb);
    const c02 = rg * gb - gg * rb;
    const c11 = rr * bb - rb * rb;
    const c12 = -(rr * gb - rg * rb);
    const c22 = rr * gg - rg * rg;
    const det = rr * c00 + rg * c01 + rb * c02;
    const inv = det > 1e-12 ? 1 / det : 0;
    const aR = (c00 * cr + c01 * cg + c02 * cb) * inv;
    const aG = (c01 * cr + c11 * cg + c12 * cb) * inv;
    const aB = (c02 * cr + c12 * cg + c22 * cb) * inv;
    ar[i] = aR;
    ag[i] = aG;
    ab[i] = aB;
    b[i] = mp - aR * mr - aG * mg - aB * mb;
  }
  return {
    ar: boxMean(ar, w, h, rad),
    ag: boxMean(ag, w, h, rad),
    ab: boxMean(ab, w, h, rad),
    b: boxMean(b, w, h, rad),
  };
}

interface BilinearTap {
  readonly i00: number;
  readonly i10: number;
  readonly i01: number;
  readonly i11: number;
  readonly w00: number;
  readonly w10: number;
  readonly w01: number;
  readonly w11: number;
}

function interpTap(plane: Float32Array, tap: BilinearTap): number {
  return (
    f32At(plane, tap.i00) * tap.w00 +
    f32At(plane, tap.i10) * tap.w10 +
    f32At(plane, tap.i01) * tap.w01 +
    f32At(plane, tap.i11) * tap.w11
  );
}

/** 将低分辨率线性系数双线性上采样，并直接作用于全分辨率 RGB 像素还原锐利发丝与衣领轮廓。 */
function applyCoeffsFullRes(
  rgba: Uint8ClampedArray,
  coeffs: GuidedCoeffs,
  dims: { readonly w: number; readonly h: number; readonly dw: number; readonly dh: number },
): Float32Array {
  const { w, h, dw, dh } = dims;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = Math.max(0, Math.min(dh - 1, ((y + 0.5) * dh) / h - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(y0 + 1, dh - 1);
    const dy = sy - y0;
    const t0 = y0 * dw;
    const t1 = y1 * dw;
    for (let x = 0; x < w; x++) {
      const sx = Math.max(0, Math.min(dw - 1, ((x + 0.5) * dw) / w - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(x0 + 1, dw - 1);
      const dx = sx - x0;
      const tap: BilinearTap = {
        i00: t0 + x0,
        i10: t0 + x1,
        i01: t1 + x0,
        i11: t1 + x1,
        w00: (1 - dx) * (1 - dy),
        w10: dx * (1 - dy),
        w01: (1 - dx) * dy,
        w11: dx * dy,
      };
      const aR = interpTap(coeffs.ar, tap);
      const aG = interpTap(coeffs.ag, tap);
      const aB = interpTap(coeffs.ab, tap);
      const bVal = interpTap(coeffs.b, tap);
      const o = (y * w + x) * 4;
      const raw =
        (aR * u8At(rgba, o) + aG * u8At(rgba, o + 1) + aB * u8At(rgba, o + 2)) / 255 + bVal;
      out[y * w + x] = clamp01((raw - HAZE_LOW) / HAZE_SPAN);
    }
  }
  return out;
}

/**
 * 使用三通道 RGB 快速导向滤波将高速分割档位（PP-HumanSeg 192×192）的粗糙概率图
 * 细化并吸附至全分辨率发丝与衣物轮廓，显著消除 1080p 下的外圈雾化光晕。
 * 领域不变量：纯单帧确定性数学运算，无跨帧历史状态；退化极小图自动回退双线性采样。
 */
export function refineFastMatteAlpha(input: FastMatteRefineInput): Float32Array {
  const { rgba, width, height, coarseAlpha, coarseWidth, coarseHeight } = input;
  if (width < 4 || height < 4) {
    return sampleBilinear(coarseAlpha, {
      sw: coarseWidth,
      sh: coarseHeight,
      dw: width,
      dh: height,
    });
  }
  const scale = Math.min(1, WORK_MAX_EDGE / Math.max(width, height));
  const dw = Math.max(4, Math.round(width * scale));
  const dh = Math.max(4, Math.round(height * scale));
  const maxRadius = Math.max(1, Math.min(Math.floor((dw - 1) / 2), Math.floor((dh - 1) / 2)));
  const cellScale = Math.max(dw / Math.max(1, coarseWidth), dh / Math.max(1, coarseHeight));
  const radius = Math.max(
    1,
    Math.min(maxRadius, MAX_GUIDED_RADIUS, Math.round(cellScale * COARSENESS_RADIUS_FACTOR)),
  );
  const guide = downsampleGuideRgb(rgba, { w: width, h: height, dw, dh });
  const alphaWork = sampleBilinear(coarseAlpha, { sw: coarseWidth, sh: coarseHeight, dw, dh });
  const coeffs = solveRgbGuidedCoeffs(guide, alphaWork, { width: dw, height: dh, radius });
  return applyCoeffsFullRes(rgba, coeffs, { w: width, h: height, dw, dh });
}
