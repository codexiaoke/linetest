import { clamp, interpolateClosedPath, mix } from './math-sampling.js';
import { parsePath, type PathTable } from './svg-path.js';

type Morph = (progress: number) => string;
const paths = new Map<string, PathTable>();
const morphs = new Map<string, Morph>();

// 表与插值器只在模块内复用，命中和淘汰都不能改变求值结果或暴露可变对象。
function cached<T>(cache: Map<string, T>, key: string, create: () => T): T {
  const value = cache.get(key) ?? create();
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > 64) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  return value;
}

function table(d: string) {
  return cached(paths, d, () => parsePath(d));
}

function fraction(value: number) {
  if (!Number.isFinite(value)) throw new RangeError('路径比例必须是有限数值');
  return clamp(value);
}

export function pathLength(d: string): number {
  return table(d).length;
}

type Vertex = PathTable['vertices'][number];

function tangent(from: Vertex, to: Vertex, t: number) {
  if (to.curve) {
    const { at, step, steps } = to.curve;
    const u = (step - 1 + t) / steps;
    // 仅在当前指令内作中心差分，尖角和子路径边界不向相邻指令借点。
    const a = at(Math.max(0, u - 1e-6));
    const b = at(Math.min(1, u + 1e-6));
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    if (Number.isFinite(angle) && (a.x !== b.x || a.y !== b.y)) return angle;
  }
  return Math.atan2(to.y - from.y, to.x - from.x);
}

function locate({ vertices, length }: PathTable, target: number) {
  // 子路径交界处取前一段的终点。起始处跳过空子路径，避免在移笔之间插值。
  let low = 1;
  let high = vertices.length - 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const vertex = vertices[mid];
    if (vertex && (vertex.distance < target || vertex.distance === 0)) low = mid + 1;
    else high = mid;
  }
  const from = vertices[low - 1];
  const to = vertices[low];
  if (!from || !to || !length) {
    const point = vertices[0];
    if (!point) throw new RangeError('SVG 路径缺少起点');
    return { from: point, to: point, t: 0 };
  }
  return { from, to, t: (target - from.distance) / (to.distance - from.distance) };
}

function position({ from, to, t }: ReturnType<typeof locate>) {
  return {
    x: t === 1 ? to.x : mix(from.x, to.x, t),
    y: t === 1 ? to.y : mix(from.y, to.y, t),
  };
}

export function pathPoint(d: string, u: number) {
  const path = table(d);
  const segment = locate(path, fraction(u) * path.length);
  return { ...position(segment), angle: tangent(segment.from, segment.to, segment.t) };
}

export function pathPoints(d: string, count: number, start = 0, end = 1) {
  if (!Number.isInteger(count) || count < 1) throw new RangeError('路径采样点数必须是正整数');
  const path = table(d);
  const n = Math.min(2048, count);
  const a = fraction(start);
  const b = fraction(end);
  return Array.from({ length: n }, (_, i) => {
    const u = i === n - 1 && n > 1 ? b : mix(a, b, i / Math.max(1, n - 1));
    return position(locate(path, u * path.length));
  });
}

// flubber 对曲线可能走浏览器原生测量。统一传入折线，并限制其二次复杂度的轮廓对齐开销。
function polygons(d: string) {
  const path = table(d);
  const { vertices, contours } = path;
  return contours.map(({ first, last, closed }) => {
    const a = vertices[first];
    const b = vertices[last];
    if (!a || !b || (!closed && (a.x !== b.x || a.y !== b.y)) || last - first < 3) {
      throw new RangeError(
        'morphPath 只接受闭合形状：路径要以 Z 结尾或首尾重合，且至少有三个顶点。开放的线条用 pathPoints 取点后逐点插值。',
      );
    }
    const length = b.distance - a.distance;
    const count = Math.min(last - first, 512);
    const points = Array.from({ length: count }, (_, i) => {
      const point =
        count === last - first || i === 0
          ? (vertices[first + i] ?? a)
          : position(locate(path, a.distance + length * (i / count)));
      // 超出安全整数范围的坐标可能使 flubber 的长线段二分无法前进。
      if (Math.max(Math.abs(point.x), Math.abs(point.y)) > Number.MAX_SAFE_INTEGER) {
        throw new RangeError('SVG 路径坐标超出形状插值范围');
      }
      return point.x + ',' + point.y;
    });
    return { d: 'M' + points.join('L') + 'Z', length };
  });
}

function createMorph(from: string, to: string): Morph {
  const sources = polygons(from);
  const targets = polygons(to);
  if (sources.length !== targets.length)
    throw new RangeError(
      `morphPath 两个形状的闭合轮廓数量不同（${sources.length} 和 ${targets.length}）。把它们拆成数量相同的几组分别变形，或先改成单一轮廓。`,
    );
  const interpolators = sources.map((source, i) => {
    const target = targets[i];
    if (!target) throw new RangeError('形状插值缺少目标轮廓');
    const step = Math.max(10, source.length / 512, target.length / 512);
    try {
      return interpolateClosedPath(source.d, target.d, step);
    } catch {
      throw new RangeError('SVG 路径轮廓无法进行形状插值');
    }
  });
  return (t) => interpolators.map((at) => at(t)).join('');
}

export function morphPath(from: string, to: string, progress: number): string {
  const t = fraction(progress);
  if (typeof from !== 'string' || typeof to !== 'string')
    throw new TypeError('SVG 路径必须是字符串');
  const interpolate = cached(morphs, JSON.stringify([from, to]), () => createMorph(from, to));
  if (t === 0) return from;
  if (t === 1) return to;
  return interpolate(t);
}
