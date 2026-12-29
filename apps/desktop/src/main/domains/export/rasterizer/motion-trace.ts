import type { MotionTrace, WorkDocument } from '@linetest/contracts';
import type { NativeImage } from 'electron';

// 每个选区最多保留 16 张小灰度图，独立于拼图的尺寸、角标和编码质量。
const MAX_EDGE = 176;
const HALF = 5;
const RADIUS = 13;
const AREA = (2 * HALF + 1) ** 2;

interface Point {
  x: number;
  y: number;
}
interface Grid {
  width: number;
  height: number;
  scaleX: number;
  scaleY: number;
  gray: Uint8Array;
}

/** 帧号按实际采样顺序检查，不重排、不对稀疏分镜插值。 */
export function traceableWindow(indices: readonly number[], fps: WorkDocument['fps']) {
  if (indices.length < 3 || indices.length > 16) return false;
  const seconds = (frames: number) => (frames * fps.denominator) / fps.numerator;
  return (
    seconds((indices.at(-1) ?? 0) - (indices[0] ?? 0)) <= 1 &&
    indices.every((frame, i) => {
      const gap = frame - (indices[i - 1] ?? frame);
      return !i || (gap > 0 && seconds(gap) <= 0.15);
    })
  );
}

/** 从同一次裁切取样。灰度只在本组预览内使用，位移还原为原画布像素。 */
export function sampleCrop(image: NativeImage): Grid | undefined {
  const source = image.getSize();
  const scale = Math.max(1, source.width / MAX_EDGE, source.height / MAX_EDGE);
  const width = Math.round(source.width / scale);
  const height = Math.round(source.height / scale);
  if (Math.min(width, height) < 2 * HALF + 1) return;
  const small = scale === 1 ? image : image.resize({ width, height, quality: 'good' });
  const bytes = small.toBitmap({ scaleFactor: 1 });
  if (bytes.length !== width * height * 4) return;
  const gray = new Uint8Array(width * height);
  for (let p = 0; p < gray.length; p++) {
    const i = p * 4;
    gray[p] = ((bytes[i] ?? 0) + 2 * (bytes[i + 1] ?? 0) + (bytes[i + 2] ?? 0)) >> 2;
  }
  return { width, height, scaleX: source.width / width, scaleY: source.height / height, gray };
}

// 同时要求两个方向都有纹理，长直边缘和纯色区域无法确定沿边方向的位置。
function texture(grid: Grid, point: Point) {
  let horizontal = 0;
  let vertical = 0;
  for (let dy = -HALF; dy < HALF; dy++) {
    let i = (point.y + dy) * grid.width + point.x - HALF;
    for (let dx = -HALF; dx < HALF; dx++, i++) {
      const v = grid.gray[i] ?? 0;
      horizontal += Math.abs(v - (grid.gray[i + 1] ?? 0));
      vertical += Math.abs(v - (grid.gray[i + grid.width] ?? 0));
    }
  }
  return Math.min(horizontal, vertical) / AREA;
}

function templates(grid: Grid, lower: boolean, samples: readonly Grid[]) {
  const points = [];
  for (let y = HALF; y < grid.height - HALF; y += HALF) {
    const inLowerHalf = y >= grid.height / 2;
    if (inLowerHalf !== lower) continue;
    for (let x = HALF; x < grid.width - HALF; x += HALF) {
      const detail = texture(grid, { x, y });
      if (detail >= 7) points.push({ x, y, detail });
    }
  }
  // 先滤掉固定背景和字标，避免最清晰的几个位置始终挤掉移动的主体。
  return points
    .filter((p) => samples.some((frame) => frame !== grid && difference(grid, p, frame, p) > 3))
    .sort((a, b) => b.detail - a.detail)
    .slice(0, 8);
}

function difference(source: Grid, origin: Point, target: Grid, point: Point) {
  let sum = 0;
  for (let dy = -HALF; dy <= HALF; dy++) {
    const a = (origin.y + dy) * source.width + origin.x;
    const b = (point.y + dy) * target.width + point.x;
    for (let dx = -HALF; dx <= HALF; dx++) {
      sum += Math.abs((source.gray[a + dx] ?? 0) - (target.gray[b + dx] ?? 0));
    }
  }
  return sum / AREA;
}

function distance(a: Point, b: Point) {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

// 沿相邻样本搜索，但始终与中间帧的原模板比较，避免把遮挡后新出现的对象接上。
function match(source: Grid, anchor: Point, target: Grid, near: Point) {
  let best = { ...near, error: Infinity };
  const scores = [];
  for (
    let y = Math.max(HALF, near.y - RADIUS);
    y <= Math.min(target.height - HALF - 1, near.y + RADIUS);
    y++
  ) {
    for (
      let x = Math.max(HALF, near.x - RADIUS);
      x <= Math.min(target.width - HALF - 1, near.x + RADIUS);
      x++
    ) {
      const point = { x, y, error: difference(source, anchor, target, { x, y }) };
      if (point.error < best.error) best = point;
      scores.push(point);
    }
  }
  if (distance(best, near) >= RADIUS || best.error > 19) return;
  // 排除重复图案。紧邻的次优点可能来自亚像素移动，不另算一个匹配。
  if (scores.some((p) => distance(p, best) > 2 && p.error < best.error * 1.3 + 3)) return;
  return best;
}

function follow(grids: readonly Grid[], mid: number, anchor: Point & { detail: number }) {
  const base = grids[mid];
  if (!base) return;
  const points = Array<Point | null>(grids.length).fill(null);
  points[mid] = anchor;
  let cost = 0;
  for (const step of [-1, 1]) {
    let near: Point = anchor;
    for (let i = mid + step; i >= 0 && i < grids.length; i += step) {
      const frame = grids[i];
      const found = frame && match(base, anchor, frame, near);
      if (!found) break;
      points[i] = found;
      near = found;
      cost += found.error;
    }
  }
  const matched = points.filter((p) => p !== null);
  // 长窗允许两端失配，但中心必须有前后文，不能越过一次遮挡重新接上。
  if (matched.length !== points.length && !hasContext(points, mid, matched.length)) return;
  if (matched.every((p) => distance(p, anchor) < 2)) return;
  return {
    coverage: matched.length,
    score: anchor.detail / (4 + cost / matched.length),
    track: {
      atPct: [
        Math.round((100 * anchor.x) / base.width),
        Math.round((100 * anchor.y) / base.height),
      ] as [number, number],
      dxPx: points.map((p) => p && Math.round((p.x - anchor.x) * base.scaleX)),
      dyPx: points.map((p) => p && Math.round((p.y - anchor.y) * base.scaleY)),
    },
  };
}

function hasContext(points: (Point | null)[], mid: number, count: number) {
  return (
    points.length >= 8 && count >= points.length / 2 && Boolean(points[mid - 2] && points[mid + 2])
  );
}

/** 上下各保留一处覆盖最完整的移动纹理。无可靠匹配时仅交付画面。 */
export function measureMotion(samples: readonly (Grid | undefined)[]): MotionTrace | undefined {
  const mid = Math.floor(samples.length / 2);
  const base = samples[mid];
  if (!base || samples.length < 3 || samples.length > 16) return;
  const grids = samples.filter(
    (g): g is Grid =>
      g?.width === base.width &&
      g.height === base.height &&
      g.scaleX === base.scaleX &&
      g.scaleY === base.scaleY,
  );
  if (grids.length !== samples.length) return;
  const tracks = [];
  for (const lower of [false, true]) {
    const candidates = templates(base, lower, grids)
      .map((a) => follow(grids, mid, a))
      .filter((t) => t !== undefined);
    const best = candidates.sort((a, b) => b.coverage - a.coverage || b.score - a.score)[0];
    if (best) tracks.push(best.track);
  }
  if (tracks.length) return { stepPx: Math.ceil(Math.max(base.scaleX, base.scaleY)), tracks };
}
