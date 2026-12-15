import { Model, Tensor, initSync } from '../../resources/composition/rten.js';
import type { CompositionModels } from './protocol.js';
import {
  faceBoxes,
  frameBox,
  largestEmptyArea,
  subjectBoxes,
  textBoxes,
} from './composition-boxes.js';

let models: { face: Model; subject: Model; text: Model } | undefined;

/** 每个分析窗口只加载一次，按序复用模型。任务结束或中止时宿主销毁整个独占窗口和 WASM 实例。 */
export function loadCompositionModels(bytes: CompositionModels) {
  if (models) throw new Error('构图模型已加载');
  initSync({ module: new Uint8Array(bytes.runtime) });
  models = {
    face: new Model(bytes.face),
    subject: new Model(bytes.subject),
    text: new Model(bytes.text),
  };
}

const mean = [103.53, 116.28, 123.675];
const std = [57.375, 57.12, 58.395];

type ModelKind = 'face' | 'subject' | 'text';

interface InferSpec {
  readonly kind: ModelKind;
  readonly width: number;
  readonly height: number;
}

function writeBilinearBgrPixel(
  data: Uint8ClampedArray,
  input: Float32Array,
  sample: { a: number; b: number; next: number; dx: number; dy: number },
  dest: { offset: number; planeSize: number; kind: ModelKind },
): void {
  const { a, b, next, dx, dy } = sample;
  for (let c = 0; c < 3; c++) {
    const k = 2 - c;
    const upper = (data[a + k] ?? 0) * (1 - dx) + (data[b + k] ?? 0) * dx;
    const lower = (data[a + next + k] ?? 0) * (1 - dx) + (data[b + next + k] ?? 0) * dx;
    const value = upper * (1 - dy) + lower * dy;
    const channel = dest.kind === 'text' ? k : c;
    input[c * dest.planeSize + dest.offset] =
      dest.kind === 'face' ? value : (value - (mean[channel] ?? 0)) / (std[channel] ?? 1);
  }
}

// 固定半像素中心双线性采样。三份模型均使用 BGR 平面，文字模型的归一化参数顺序相反。
function pixels(image: ImageData, spec: InferSpec) {
  const { width: sw, height: sh, data } = image;
  const { kind, width, height } = spec;
  const planeSize = width * height;
  const input = new Float32Array(3 * planeSize);
  const scale = Math.min(width / sw, height / sh);
  const w = kind === 'text' ? width : Math.max(1, Math.round(sw * scale));
  const h = kind === 'text' ? height : Math.max(1, Math.round(sh * scale));
  const left = Math.floor((width - w) / 2);
  const top = Math.floor((height - h) / 2);
  for (let y = 0; y < h; y++) {
    const sy = Math.max(0, Math.min(sh - 1, ((y + 0.5) * sh) / h - 0.5));
    const y0 = Math.floor(sy);
    const dy = sy - y0;
    const next = y0 + 1 < sh ? 4 * sw : 0;
    for (let x = 0; x < w; x++) {
      const sx = Math.max(0, Math.min(sw - 1, ((x + 0.5) * sw) / w - 0.5));
      const x0 = Math.floor(sx);
      const a = 4 * (y0 * sw + x0);
      writeBilinearBgrPixel(
        data,
        input,
        { a, b: a + (x0 + 1 < sw ? 4 : 0), next, dx: sx - x0, dy },
        { offset: (top + y) * width + left + x, planeSize, kind },
      );
    }
  }
  return { input, box: frameBox(left, top, w, h) };
}

function infer(model: Model, image: ImageData, spec: InferSpec) {
  const { input, box } = pixels(image, spec);
  const tensor = Tensor.floatTensor(Uint32Array.of(1, 3, spec.height, spec.width), input);
  // run 按值接管输入张量，返回的每个输出由调用方在复制数据后释放。
  const outputs = model.run(model.inputIds(), [tensor], model.outputIds());
  try {
    return {
      box,
      values: outputs.map((o) => {
        const values = o.floatData();
        if (!values) throw new Error('构图模型输出类型错误');
        return values;
      }),
    };
  } finally {
    for (const out of outputs) out.free();
  }
}

/** 聚合单镜头代表帧，模型只输出位置与类别，不做身份识别和文字转录。 */
export function analyzeCompositionPixels(image: ImageData) {
  if (!models) throw new Error('构图模型未加载');
  const face = infer(models.face, image, { kind: 'face', width: 640, height: 640 });
  const faces = faceBoxes(face.values, face.box);
  const subject = infer(models.subject, image, { kind: 'subject', width: 416, height: 416 });
  const subjects = subjectBoxes(subject.values, subject.box);
  const align = (v: number) => Math.max(32, Math.round(v / 32) * 32);
  const width = align(image.width);
  const height = align(image.height);
  const [map] = infer(models.text, image, { kind: 'text', width, height }).values;
  if (!map || map.length !== width * height) throw new Error('文字响应图尺寸错误');
  const text = textBoxes(map, width, height);
  return {
    faces,
    faceCount: faces.length,
    subjects,
    text,
    emptyArea: largestEmptyArea([...faces, ...subjects, ...text]),
  };
}

/** JPEG 只在离屏窗口内解码，不对素材原件或工作台图像做读写。 */
export async function detectComposition(jpeg: Uint8Array) {
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }), {
    colorSpaceConversion: 'none',
  });
  try {
    const { width, height } = bitmap;
    if (Math.max(width, height) > 960) throw new Error('构图采样画面超出尺寸限制');
    const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('无法读取构图采样画面');
    ctx.drawImage(bitmap, 0, 0);
    return analyzeCompositionPixels(ctx.getImageData(0, 0, width, height));
  } finally {
    bitmap.close();
  }
}
