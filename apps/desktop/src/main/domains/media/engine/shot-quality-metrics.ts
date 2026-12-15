// 统一到固定网格，使各分辨率的差分、位移阈值可比。最短 0.5 秒镜头有 5 个采样点。
export const QUALITY_WIDTH = 256;
export const QUALITY_HEIGHT = 144;
export const QUALITY_FRAME_SIZE = QUALITY_WIDTH * QUALITY_HEIGHT;
// 全范围灰度两端各留约 3% 的编码误差。
export const CLIP_MARGIN = 8;

const MIN_SUPPORT = 5;
const MIN_BLOCK_VARIANCE = 25;
// 三行三列去中心。粗搜留足细搜余量，稀疏取样间距与粗搜步长互质。
const SEARCH_X = 32;
const SEARCH_Y = 20;
const COARSE_STEP = 4;

export interface FrameMotion {
  readonly x: number;
  readonly y: number;
}

export interface FrameQualityMeasurement {
  readonly luma: number;
  readonly hasDetail: boolean;
  readonly clear: boolean;
  readonly shadows: number;
  readonly highlights: number;
  readonly variance: number;
}

function buildBlockPoints(top: number, left: number): number[] {
  const points: number[] = [];
  for (let y = top; y < top + 32; y += 5) {
    for (let x = left; x < left + 60; x += 5) points.push(y * QUALITY_WIDTH + x);
  }
  return points;
}

const BLOCKS: number[][] = [];
for (const top of [24, 56, 88]) {
  for (const left of [36, 98, 160]) {
    if (top === 56 && left === 98) continue;
    BLOCKS.push(buildBlockPoints(top, left));
  }
}

/** 每块独立去均值并归一化对比度。沿直线移动时单块有多个等价解，合并各块对同一位移的支持再选峰。 */
export function estimateFrameDisplacement(
  previous: Uint8Array,
  current: Uint8Array,
): FrameMotion | undefined {
  const blocks = BLOCKS.flatMap((points) => {
    const n = points.length;
    let sum = 0;
    let squares = 0;
    for (const i of points) {
      const a = previous[i] ?? 0;
      sum += a;
      squares += a * a;
    }
    const energy = squares - (sum * sum) / n;
    return energy >= MIN_BLOCK_VARIANCE * n ? [{ points, mean: sum / n, energy }] : [];
  });
  if (blocks.length < MIN_SUPPORT) return undefined;

  let x = 0;
  let y = 0;
  let best = 0;
  let votes = 0;

  function match(dx: number, dy: number): void {
    const offset = dy * QUALITY_WIDTH + dx;
    let score = 0;
    let support = 0;
    for (const { points, mean, energy } of blocks) {
      let total = 0;
      let power = 0;
      let cross = 0;
      for (const i of points) {
        const b = current[i + offset] ?? 0;
        total += b;
        power += b * b;
        cross += (previous[i] ?? 0) * b;
      }
      const other = power - (total * total) / points.length;
      if (other < MIN_BLOCK_VARIANCE * points.length) continue;
      const correlation = (cross - mean * total) / Math.sqrt(energy * other);
      // 低相关块不拉偏搜索峰，最终位移还需八块中至少五块有强相关。
      score += Math.max(0, correlation - 0.4);
      if (correlation >= 0.7) support++;
    }
    if (score > best || (score === best && dx * dx + dy * dy < x * x + y * y)) {
      x = dx;
      y = dy;
      best = score;
      votes = support;
    }
  }

  match(0, 0);
  const initial = best;
  // 满分每块 0.6。近乎静止时略过搜索，微弱改善不足以认定位移。
  if (best >= 0.59 * blocks.length) return { x, y };
  for (let dy = -SEARCH_Y; dy <= SEARCH_Y; dy += COARSE_STEP) {
    for (let dx = -SEARCH_X; dx <= SEARCH_X; dx += COARSE_STEP) match(dx, dy);
  }
  const coarseX = x;
  const coarseY = y;
  const radius = COARSE_STEP - 1;
  for (let dy = coarseY - radius; dy <= coarseY + radius; dy++) {
    for (let dx = coarseX - radius; dx <= coarseX + radius; dx++) match(dx, dy);
  }
  if (votes < MIN_SUPPORT) return undefined;
  if (best - initial < 0.02 * blocks.length) return { x: 0, y: 0 };
  return { x, y };
}

function isInteriorPixel(index: number): boolean {
  if (index < QUALITY_WIDTH || index >= QUALITY_FRAME_SIZE - QUALITY_WIDTH) return false;
  const col = index % QUALITY_WIDTH;
  return col !== 0 && col !== QUALITY_WIDTH - 1;
}

function pixelLaplacian(frame: Uint8Array, index: number, pixel: number) {
  const left = frame[index - 1] ?? 0;
  const right = frame[index + 1] ?? 0;
  const up = frame[index - QUALITY_WIDTH] ?? 0;
  const down = frame[index + QUALITY_WIDTH] ?? 0;
  return {
    laplacian: 4 * pixel - left - right - up - down,
    step: Math.max(Math.abs(pixel - left), Math.abs(pixel - up)),
  };
}

/** 四邻域拉普拉斯方差与截断比例共用同一张灰度帧，不把图像边界当作锐利边缘。 */
export function measureFrameQuality(frame: Uint8Array): FrameQualityMeasurement {
  let sharpEdges = 0;
  let edges = 0;
  let low = 255;
  let high = 0;
  let maxStep = 0;
  let total = 0;
  let shadows = 0;
  let highlights = 0;
  let sum = 0;
  let squares = 0;
  for (let i = 0; i < QUALITY_FRAME_SIZE; i++) {
    const pixel = frame[i] ?? 0;
    total += pixel;
    low = Math.min(low, pixel);
    high = Math.max(high, pixel);
    if (pixel <= CLIP_MARGIN) shadows++;
    if (pixel >= 255 - CLIP_MARGIN) highlights++;
    if (!isInteriorPixel(i)) continue;
    const { laplacian, step } = pixelLaplacian(frame, i, pixel);
    maxStep = Math.max(maxStep, step);
    const absLaplacian = Math.abs(laplacian);
    if (absLaplacian >= 64) sharpEdges++;
    if (pixel < 255 - CLIP_MARGIN && absLaplacian >= 48) edges++;
    sum += laplacian;
    squares += laplacian * laplacian;
  }
  const area = (QUALITY_WIDTH - 2) * (QUALITY_HEIGHT - 2);
  const smoothGradient =
    high - low >= 16 && maxStep <= 5 && shadows + highlights < QUALITY_FRAME_SIZE * 0.01;
  return {
    luma: total / QUALITY_FRAME_SIZE,
    // σ6 的最强边缘响应约为 46，黄昏机翼约为 95。要求多处响应，避免单个噪点掩盖失焦。
    hasDetail: edges >= 40,
    clear: sharpEdges >= 4 || smoothGradient,
    shadows,
    highlights,
    variance: Math.max(0, squares / area - (sum / area) ** 2),
  };
}
