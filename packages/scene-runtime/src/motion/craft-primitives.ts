/** 2D 相似变换姿态（平移、统一缩放、旋转弧度），用于跨镜锚点精确对齐。 */
export interface Pose2D {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  readonly angle: number;
}

/** 移动轮廓防碰撞排列选项。 */
export interface RowOffsetsOptions {
  /** 指定后将全部元素以精确间距紧凑居中到该坐标。 */
  readonly center?: number;
  /** 可选安全区边界 `[minEdge, maxEdge]`，解算结果保证所有轮廓落在区间内。 */
  readonly limits?: readonly [number, number];
}

/** 行内让位交换槽位的可选参数。 */
export interface ExchangeSlotOptions {
  /** 切点进度（0..1，默认 0.45），低于此值保持旧内容，达到后切入新内容。 */
  readonly cutAt?: number;
  /** 切点前的预留扩展余量（像素，默认 16）。 */
  readonly clearance?: number;
}

/** 行内让位交换槽位的单帧求值结果。 */
export interface ExchangeSlotState {
  /** 当前槽位宽度（像素）。 */
  readonly width: number;
  /** 是否已跨过切点进入新内容阶段。 */
  readonly switched: boolean;
  /** 切入后新内容落位进度 [0, 1]，切前恒为 0。 */
  readonly resolve: number;
}

/** 居中排版单槽项：既可传纯宽度，也可附带原始左边缘用于计算平移量 dx。 */
export type TextLineSlotInput = number | { readonly width: number; readonly originX?: number };

/** 居中排版单个槽位的屏幕几何结果。 */
export interface TextLineSlot {
  readonly left: number;
  readonly right: number;
  readonly center: number;
  readonly width: number;
  readonly dx: number;
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function smooth(t: number): number {
  const u = clamp01(t);
  return u * u * (3 - 2 * u);
}

interface PavBlock {
  start: number;
  end: number;
  sum: number;
  count: number;
}

function isotonicNonDecreasing(values: readonly number[]): number[] {
  const blocks: PavBlock[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i] ?? 0;
    blocks.push({ start: i, end: i, sum: v, count: 1 });
    while (blocks.length >= 2) {
      const last = blocks[blocks.length - 1];
      const prev = blocks[blocks.length - 2];
      if (!last || !prev || prev.sum / prev.count <= last.sum / last.count) break;
      prev.end = last.end;
      prev.sum += last.sum;
      prev.count += last.count;
      blocks.pop();
    }
  }
  const out = new Array<number>(values.length).fill(0);
  for (const block of blocks) {
    const mean = block.sum / block.count;
    for (let i = block.start; i <= block.end; i++) out[i] = mean;
  }
  return out;
}

/**
 * 计算有序运动轮廓的最小平方偏移量，保持顺序与最小间距 `minGap`，消除多元素运动碰撞。
 * 改编自等序回归（PAV），完全无状态且跳帧确定；总宽度超出 `limits` 时抛出 RangeError。
 */
export function rowOffsets(
  edges: readonly (readonly [number, number])[],
  minGap: number,
  options?: RowOffsetsOptions,
): number[] {
  if (!edges.length) return [];
  if (!Number.isFinite(minGap) || minGap < 0) {
    throw new RangeError('rowOffsets 的 minGap 必须为非负有限数');
  }
  const widths = edges.map(([left, right]) => {
    if (!Number.isFinite(left) || !Number.isFinite(right) || right < left) {
      throw new RangeError('rowOffsets 需要有效的 [left, right] 轮廓区间');
    }
    return right - left;
  });
  const offsets: number[] = [];
  let acc = 0;
  for (let i = 0; i < widths.length; i++) {
    offsets.push(acc);
    acc += (widths[i] ?? 0) + minGap;
  }
  const totalSpan = acc - minGap;
  const limits = options?.limits;
  if (limits && limits[1] - limits[0] < totalSpan - 1e-6) {
    throw new RangeError('轮廓总宽度与最小间距超出 limits 安全区');
  }
  if (options?.center !== undefined) {
    let start = options.center - totalSpan / 2;
    if (limits) start = Math.max(limits[0], Math.min(limits[1] - totalSpan, start));
    return edges.map(([left], i) => start + (offsets[i] ?? 0) - left);
  }
  const shifted = edges.map(([left], i) => left - (offsets[i] ?? 0));
  const solved = isotonicNonDecreasing(shifted);
  const clamped = limits
    ? solved.map((v) => Math.max(limits[0], Math.min(limits[1] - totalSpan, v)))
    : solved;
  return edges.map(([left], i) => (clamped[i] ?? 0) + (offsets[i] ?? 0) - left);
}

function centroid(points: readonly (readonly [number, number])[]): readonly [number, number] {
  let x = 0;
  let y = 0;
  for (const [px, py] of points) {
    x += px;
    y += py;
  }
  return [x / points.length, y / points.length];
}

/**
 * 2D 最小二乘相似变换拟合（平移 + 统一缩放 + 旋转），用于将旧镜头锚点无缝交接到新镜头坐标。
 * 至少需要 2 对不重合的对应点；输入退化时抛出 RangeError。
 */
export function fitPose(
  localPoints: readonly (readonly [number, number])[],
  screenPoints: readonly (readonly [number, number])[],
): Pose2D {
  const n = localPoints.length;
  if (n < 2 || n !== screenPoints.length) {
    throw new RangeError('fitPose 需要至少两对等长的二维对应点');
  }
  const [lx, ly] = centroid(localPoints);
  const [sx, sy] = centroid(screenPoints);
  let denom = 0;
  let cosSum = 0;
  let sinSum = 0;
  for (let i = 0; i < n; i++) {
    const local = localPoints[i] ?? [0, 0];
    const screen = screenPoints[i] ?? [0, 0];
    const px = local[0] - lx;
    const py = local[1] - ly;
    const qx = screen[0] - sx;
    const qy = screen[1] - sy;
    denom += px * px + py * py;
    cosSum += px * qx + py * qy;
    sinSum += px * qy - py * qx;
  }
  if (denom <= 1e-9) throw new RangeError('fitPose 的局部参考点不能全部重合');
  const a = cosSum / denom;
  const b = sinSum / denom;
  return {
    x: sx - (a * lx - b * ly),
    y: sy - (b * lx + a * ly),
    scale: Math.hypot(a, b),
    angle: Math.atan2(b, a),
  };
}

/** 将局部二维点经 `fitPose` 得到的 2D 相似变换映射到目标画布坐标。 */
export function applyPose(pose: Pose2D, point: readonly [number, number]): [number, number] {
  const cos = Math.cos(pose.angle) * pose.scale;
  const sin = Math.sin(pose.angle) * pose.scale;
  return [pose.x + cos * point[0] - sin * point[1], pose.y + sin * point[0] + cos * point[1]];
}

/**
 * 行内文字/图形让位交换：切点前平滑撑开预留槽位，切点处利落切换内容并回落到新宽度。
 * 适合「一句话中间动态腾出空位插入图片或控件」的动效排字。
 */
export function exchangeSlot(
  progress: number,
  oldWidth: number,
  newWidth: number,
  options?: ExchangeSlotOptions,
): ExchangeSlotState {
  const p = clamp01(progress);
  const cutAt = Math.max(0.05, Math.min(0.95, options?.cutAt ?? 0.45));
  const clearance = Math.max(0, options?.clearance ?? 16);
  const peak = Math.max(oldWidth, newWidth) + clearance;
  if (p < cutAt) {
    const open = smooth(p / cutAt);
    return { width: oldWidth + (peak - oldWidth) * open, switched: false, resolve: 0 };
  }
  const u = clamp01((p - cutAt) / (1 - cutAt));
  const resolve = 1 - (1 - u) ** 3;
  return { width: peak + (newWidth - peak) * resolve, switched: true, resolve };
}

/** 计算一行文字与内嵌图形混合排列时的光学居中槽位，支持安全区约束。 */
export function textLineSlots(
  items: readonly TextLineSlotInput[],
  centerX: number,
  gap: number,
  safe?: readonly [number, number],
): TextLineSlot[] {
  if (!items.length) return [];
  const parsed = items.map((item) =>
    typeof item === 'number'
      ? { width: Math.max(0, item), originX: 0 }
      : { width: Math.max(0, item.width), originX: item.originX ?? 0 },
  );
  const totalWidth =
    parsed.reduce((sum, item) => sum + item.width, 0) + Math.max(0, parsed.length - 1) * gap;
  let cursor = centerX - totalWidth / 2;
  if (safe) {
    cursor = Math.max(safe[0], Math.min(safe[1] - totalWidth, cursor));
  }
  return parsed.map(({ width, originX }) => {
    const left = cursor;
    const right = cursor + width;
    cursor = right + gap;
    return { left, right, center: (left + right) / 2, width, dx: left - originX };
  });
}
