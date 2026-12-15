import type { NormalizedRect, ShotComposition } from '@linetest/contracts';

type Detection = ShotComposition['faces'][number];
type Subject = ShotComposition['subjects'][number];
const categories =
  'person,bicycle,car,motorcycle,airplane,bus,train,truck,boat,traffic light,fire hydrant,stop sign,parking meter,bench,bird,cat,dog,horse,sheep,cow,elephant,bear,zebra,giraffe,backpack,umbrella,handbag,tie,suitcase,frisbee,skis,snowboard,sports ball,kite,baseball bat,baseball glove,skateboard,surfboard,tennis racket,bottle,wine glass,cup,fork,knife,spoon,bowl,banana,apple,sandwich,orange,broccoli,carrot,hot dog,pizza,donut,cake,chair,couch,potted plant,bed,dining table,toilet,tv,laptop,mouse,remote,keyboard,cell phone,microwave,oven,toaster,sink,refrigerator,book,clock,vase,scissors,teddy bear,hair drier,toothbrush'.split(
    ',',
  );

const unit = (v: number) => Math.min(10000, Math.max(0, Math.round(v * 10000)));

export type BoxMapper = (
  ...args: [x1: number, y1: number, x2: number, y2: number, score: number]
) => Detection | undefined;

/** 按未补边的实际内容反算框，先量化两端再相减，裁掉落在黑边上的检测。 */
export function frameBox(left: number, top: number, width: number, height: number): BoxMapper {
  return (...args): Detection | undefined => {
    const [x1, y1, x2, y2, score] = args;
    const x = unit((x1 - left) / width);
    const y = unit((y1 - top) / height);
    const w = unit((x2 - left) / width) - x;
    const h = unit((y2 - top) / height) - y;
    if (w > 0 && h > 0) {
      return {
        x: x / 10000,
        y: y / 10000,
        width: w / 10000,
        height: h / 10000,
        confidence: unit(score) / 10000,
      };
    }
  };
}

function overlap(a: NormalizedRect, b: NormalizedRect) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / (a.width * a.height + b.width * b.height - w * h);
}

// 置信度相同保持原扫描顺序，确保同图重复推理选中相同的框。
function suppress<T extends Detection>(boxes: T[], threshold: number, limit = 64) {
  const kept: T[] = [];
  for (const b of boxes.sort((a, b) => b.confidence - a.confidence)) {
    if (!kept.some((a) => overlap(a, b) > threshold)) kept.push(b);
    if (kept.length === limit) break;
  }
  return kept;
}

const strides = [8, 16, 32];

/** YuNet 的三个尺度分别输出分类分数、目标分数及相对中心和宽高的对数。 */
export function faceBoxes(outputs: Float32Array[], box: BoxMapper) {
  const boxes: Detection[] = [];
  for (const [i, stride] of strides.entries()) {
    const cls = outputs[i];
    const obj = outputs[i + 3];
    const coords = outputs[i + 6];
    const cols = 640 / stride;
    if (!cls || !obj || !coords) throw new Error('人脸输出不完整');
    for (const [j, p] of cls.entries()) {
      const score = Math.sqrt(p * (obj[j] ?? 0));
      if (score < 0.65) continue;
      const cx = ((j % cols) + (coords[4 * j] ?? 0)) * stride;
      const cy = (Math.floor(j / cols) + (coords[4 * j + 1] ?? 0)) * stride;
      const w = (Math.exp(coords[4 * j + 2] ?? 0) * stride) / 2;
      const h = (Math.exp(coords[4 * j + 3] ?? 0) * stride) / 2;
      const b = box(cx - w, cy - h, cx + w, cy + h, score);
      if (b) boxes.push(b);
    }
  }
  return suppress(boxes, 0.3);
}

// NanoDet 每条边由八档离散距离预测，取 softmax 概率加权的期望值。
function distance(values: Float32Array, start: number, stride: number) {
  let mass = 0;
  let sum = 0;
  for (let k = 0; k < 8; k++) {
    const weight = Math.exp(values[start + k] ?? 0);
    mass += weight;
    sum += k * weight;
  }
  return (stride * sum) / mass;
}

function bestSubjectClass(
  cls: Float32Array,
  cellIndex: number,
): { best: number; category: string } {
  let best = 0;
  let category = '';
  const offset = 80 * cellIndex;
  for (let k = 0; k < 80; k++) {
    const p = cls[offset + k] ?? 0;
    if (p > best) {
      best = p;
      category = categories[k] ?? '';
    }
  }
  return { best, category };
}

/** 固定 COCO 类别顺序，按尺度解码并在原画幅中抑制重复框。 */
export function subjectBoxes(outputs: Float32Array[], box: BoxMapper) {
  const boxes: Subject[] = [];
  for (const [i, stride] of strides.entries()) {
    const cls = outputs[i];
    const coords = outputs[i + 3];
    const cols = 416 / stride;
    if (!cls || !coords) throw new Error('主体输出不完整');
    for (let j = 0; j < cols * cols; j++) {
      const { best, category } = bestSubjectClass(cls, j);
      if (best < 0.35) continue;
      const cx = (j % cols) * stride + (stride - 1) / 2;
      const cy = Math.floor(j / cols) * stride + (stride - 1) / 2;
      const d = (k: number) => distance(coords, 32 * j + 8 * k, stride);
      const b = box(cx - d(0), cy - d(1), cx + d(2), cy + d(3), best);
      if (b) boxes.push({ ...b, category });
    }
  }
  return suppress(boxes, 0.6);
}

function enqueueNeighbors(
  x: number,
  y: number,
  bounds: { width: number; height: number },
  visit: (idx: number) => void,
): void {
  const rowEnd = Math.min(bounds.height - 1, y + 1);
  const colEnd = Math.min(bounds.width - 1, x + 1);
  for (let row = Math.max(0, y - 1); row <= rowEnd; row++) {
    for (let col = Math.max(0, x - 1); col <= colEnd; col++) {
      visit(row * bounds.width + col);
    }
  }
}

/** DB 概率图按八邻域聚合，用连通区域均值过滤噪点，按面积与周长外扩近似文字行外接框。 */
export function textBoxes(map: Float32Array, width: number, height: number) {
  const boxes: Detection[] = [];
  const box = frameBox(0, 0, width, height);
  const queue = new Int32Array(map.length);
  const bounds = { width, height };
  for (let i = 0; i < map.length; i++) {
    if ((map[i] ?? 0) < 0.3) continue;
    let count = 0;
    let sum = 0;
    let x1 = width;
    let y1 = height;
    let x2 = 0;
    let y2 = 0;
    const visit = (idx: number) => {
      const value = map[idx] ?? 0;
      if (value < 0.3) return;
      sum += value;
      queue[count++] = idx;
      map[idx] = 0;
    };
    visit(i);
    for (let j = 0; j < count; j++) {
      const idx = queue[j] ?? 0;
      const x = idx % width;
      const y = Math.floor(idx / width);
      x1 = Math.min(x1, x);
      y1 = Math.min(y1, y);
      x2 = Math.max(x2, x + 1);
      y2 = Math.max(y2, y + 1);
      enqueueNeighbors(x, y, bounds, visit);
    }
    const w = x2 - x1;
    const h = y2 - y1;
    if (Math.min(w, h) < 3 || count < 16 || sum / count < 0.6) continue;
    const pad = (1.5 * count) / (2 * (w + h));
    const b = box(x1 - pad, y1 - pad, x2 + pad, y2 + pad, sum / count);
    if (b) boxes.push(b);
  }
  return suppress(boxes, 0.6, 128);
}

function bestRectEndingAt(
  heights: Uint8Array,
  row: number,
  x: number,
  gridSize: number,
): { rect: NormalizedRect; area: number } | undefined {
  let h = gridSize;
  let bestArea = 0;
  let bestRect: NormalizedRect | undefined;
  for (let left = x; left >= 0 && h > 0; left--) {
    h = Math.min(h, heights[left] ?? 0);
    const w = x - left + 1;
    if (w * h > bestArea) {
      bestArea = w * h;
      bestRect = {
        x: left / gridSize,
        y: (row + 1 - h) / gridSize,
        width: w / gridSize,
        height: h / gridSize,
      };
    }
  }
  return bestRect ? { rect: bestRect, area: bestArea } : undefined;
}

/** 32×32 网格中，凡相交均算占用。逐行枚举底边和连续空列，等面积优先先扫描到的位置。 */
export function largestEmptyArea(boxes: NormalizedRect[]): NormalizedRect | null {
  const n = 32;
  const heights = new Uint8Array(n);
  let best: NormalizedRect | null = null;
  let area = 0;
  for (let row = 0; row < n; row++) {
    for (let x = 0; x < n; x++) {
      const used = boxes.some(
        (b) =>
          b.x * n < x + 1 &&
          (b.x + b.width) * n > x &&
          b.y * n < row + 1 &&
          (b.y + b.height) * n > row,
      );
      heights[x] = used ? 0 : (heights[x] ?? 0) + 1;
      const candidate = bestRectEndingAt(heights, row, x, n);
      if (candidate && candidate.area > area) {
        best = candidate.rect;
        area = candidate.area;
      }
    }
  }
  return best;
}
