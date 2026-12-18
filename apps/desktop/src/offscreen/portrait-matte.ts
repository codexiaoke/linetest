import { Model, Tensor, initSync } from '../../resources/composition/rten.js';
import { refineFastMatteAlpha } from './portrait-matte-refine.js';
import type { PortraitMatteModel, PortraitMatteInput } from './protocol.js';

type Variant = PortraitMatteModel['variant'];
const models = new Map<Variant, Model>();
let selected: Variant | undefined;

/** 只加载宿主校验过的固定权重。同页切换画质时保留两种模型，不留任何上帧数据。 */
export function loadPortraitMatteModel({ runtime, model, variant }: PortraitMatteModel): void {
  if (!models.has(variant)) {
    initSync({ module: new Uint8Array(runtime) });
    models.set(variant, new Model(model));
  }
  selected = variant;
}

/** 页面结束时主动归还 WASM 堆中的模型，不能只丢弃 JS 引用。 */
export function disposePortraitMatteResources(): void {
  for (const model of models.values()) model.free();
  models.clear();
  selected = undefined;
}

function canvasContext(width: number, height: number) {
  const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('无法创建人像抠像画布');
  return ctx;
}

function inputSize(bitmap: ImageBitmap, variant: Variant) {
  if (variant === 'pphumanseg') return { width: 192, height: 192 };
  const scale = 512 / Math.max(bitmap.width, bitmap.height);
  const align = (size: number) => Math.max(1, Math.round((size * scale) / 32)) * 32;
  return { width: align(bitmap.width), height: align(bitmap.height) };
}

function inputPixels(bitmap: ImageBitmap, width: number, height: number) {
  const ctx = canvasContext(width, height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, width, height);
  const { data } = ctx.getImageData(0, 0, width, height);
  const plane = width * height;
  const rgb = new Float32Array(plane * 3);
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < plane; i++) {
      rgb[c * plane + i] = ((data[i * 4 + c] ?? 0) / 255 - 0.5) / 0.5;
    }
  }
  return Tensor.floatTensor(Uint32Array.of(1, 3, height, width), rgb);
}

function segmentationAlpha(data: Float32Array, width: number, height: number) {
  const alpha = new Float32Array(width * height);
  for (let i = 0; i < alpha.length; i++) {
    const bg = data[i] ?? 0;
    const fg = data[i + alpha.length] ?? 0;
    const max = Math.max(bg, fg);
    const eFg = Math.exp(fg - max);
    alpha[i] = eFg / (eFg + Math.exp(bg - max));
  }
  // 保留 192×192 原始锐利前景概率，后续统一交由全分辨率 RGB 导向滤波贴合真实发丝轮廓。
  return alpha;
}

function infer(bitmap: ImageBitmap, model: Model, variant: Variant) {
  const { width, height } = inputSize(bitmap, variant);
  const fast = variant === 'pphumanseg';
  // 固定哈希的 PP-HumanSeg 最终节点已经做过 softmax。取转换 NHWC 前的 NCHW logits，避免重复归一化。
  const logits = fast ? model.findNode('bilinear_interp_v2_13.tmp_0') : undefined;
  if (fast && logits === undefined) throw new Error('人像分割模型缺少原始分数');
  const ids = logits === undefined ? model.outputIds() : Uint32Array.of(logits);
  const input = inputPixels(bitmap, width, height);
  const outputs = model.run(model.inputIds(), [input], ids);
  try {
    const output = outputs[0];
    const data = output?.floatData();
    if (!data || output?.shape().join() !== [1, fast ? 2 : 1, height, width].join()) {
      throw new Error('人像抠像模型输出尺寸或类型错误');
    }
    if (!data.every(Number.isFinite)) throw new Error('人像抠像模型输出无效');
    const alpha = fast ? segmentationAlpha(data, width, height) : data.map(clamp);
    return { width, height, alpha };
  } finally {
    // run 接管输入，floatData 返回副本，输出张量无论校验是否通过都须释放。
    for (const output of outputs) output.free();
  }
}

function clamp(value: number) {
  return Math.max(0, Math.min(1, value));
}

function writePixelAlpha(
  data: Uint8ClampedArray,
  offset: number,
  value: number,
  mode: PortraitMatteInput['mode'],
) {
  if (mode === 'mask') {
    data[offset] = data[offset + 1] = data[offset + 2] = value;
    data[offset + 3] = 255;
    return;
  }
  // 完全透明像素清零色值，减小透明 PNG 体积并防止缩放插值带出背景残色。
  if (value === 0) data[offset] = data[offset + 1] = data[offset + 2] = 0;
  data[offset + 3] = value;
}

function writeAlphaToImage(
  image: ImageData,
  alpha: Float32Array,
  mode: PortraitMatteInput['mode'],
) {
  const { data } = image;
  for (let p = 0; p < alpha.length; p++) {
    const value = Math.round(clamp(alpha[p] ?? 0) * 255);
    writePixelAlpha(data, p * 4, value, mode);
  }
}

// 在浮点概率图上按半像素中心双线性采样，供高分辨率 MODNet 保留原始发丝过渡。
function compositeBilinear(
  image: ImageData,
  map: ReturnType<typeof infer>,
  mode: PortraitMatteInput['mode'],
) {
  const { data, width, height } = image;
  const { width: w, height: h, alpha } = map;
  for (let y = 0; y < height; y++) {
    const sy = Math.max(0, Math.min(h - 1, ((y + 0.5) * h) / height - 0.5));
    const top = Math.floor(sy) * w;
    const bottom = Math.min(top + w, (h - 1) * w);
    const dy = sy - Math.floor(sy);
    for (let x = 0; x < width; x++) {
      const sx = Math.max(0, Math.min(w - 1, ((x + 0.5) * w) / width - 0.5));
      const left = Math.floor(sx);
      const right = Math.min(left + 1, w - 1);
      const dx = sx - left;
      const a = (alpha[top + left] ?? 0) * (1 - dx) + (alpha[top + right] ?? 0) * dx;
      const b = (alpha[bottom + left] ?? 0) * (1 - dx) + (alpha[bottom + right] ?? 0) * dx;
      const value = Math.round(clamp(a * (1 - dy) + b * dy) * 255);
      writePixelAlpha(data, (y * width + x) * 4, value, mode);
    }
  }
}

/** 每次只读取单帧字节和明确的模型；并发请求先固定模型，再异步解码。 */
export async function computePortraitMatte(input: PortraitMatteInput) {
  const variant = input.variant ?? selected;
  const model = variant && models.get(variant);
  if (!model || !variant) throw new Error('人像抠像模型尚未加载');
  const blob = new Blob([new Uint8Array(input.imageBytes)], { type: input.mimeType });
  const bitmap = await createImageBitmap(blob);
  try {
    const { width: widthPx, height: heightPx } = bitmap;
    const ctx = canvasContext(widthPx, heightPx);
    ctx.drawImage(bitmap, 0, 0);
    const image = ctx.getImageData(0, 0, widthPx, heightPx);
    const map = infer(bitmap, model, variant);
    if (variant === 'pphumanseg') {
      const refined = refineFastMatteAlpha({
        rgba: image.data,
        width: widthPx,
        height: heightPx,
        coarseAlpha: map.alpha,
        coarseWidth: map.width,
        coarseHeight: map.height,
      });
      writeAlphaToImage(image, refined, input.mode);
    } else {
      compositeBilinear(image, map, input.mode);
    }
    ctx.putImageData(image, 0, 0);
    const png = await ctx.canvas.convertToBlob({ type: 'image/png' });
    return { pngBytes: new Uint8Array(await png.arrayBuffer()), widthPx, heightPx };
  } finally {
    bitmap.close();
  }
}
