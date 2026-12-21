import type { Point } from '../core/geometry-types.js';

interface Vertex extends Point {
  readonly distance: number;
  /** 曲线段保留参数区间，取方向时避免逐段弦角造成转向跳动。 */
  readonly curve?: { at: (t: number) => Point; step: number; steps: number };
}

interface Contour {
  readonly first: number;
  last: number;
  closed: boolean;
}

/** 各子路径共享累计弧长，移笔只记录新起点，不增加长度。 */
export interface PathTable {
  readonly vertices: Vertex[];
  readonly contours: Contour[];
  readonly length: number;
}

function invalid(reason: string): never {
  throw new RangeError('SVG 路径无效，' + reason);
}

// 每次只读取当前参数，圆弧的两个标志位允许紧挨彼此或终点数字。
class PathReader {
  private index = 0;
  private afterNumber = false;
  private readonly number = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;

  constructor(private readonly d: string) {}

  private skipSpaces() {
    while (/[ \n\r\t]/.test(this.d[this.index] ?? '')) this.index++;
  }

  command(repeat: string) {
    this.skipSpaces();
    const ch = this.d[this.index];
    if (!ch) return '';
    if (/[MmLlHhVvCcSsQqTtAaZz]/.test(ch)) {
      this.index++;
      this.afterNumber = false;
      return ch;
    }
    if (!repeat || /[a-z]/i.test(ch)) invalid(`第 ${this.index + 1} 位缺少合法命令`);
    return repeat;
  }

  read(flag = false) {
    this.skipSpaces();
    if (this.afterNumber && this.d[this.index] === ',') {
      this.index++;
      this.skipSpaces();
    }
    this.afterNumber = true;
    if (flag) {
      const ch = this.d[this.index++];
      if (ch !== '0' && ch !== '1') invalid('圆弧标志必须为 0 或 1');
      return Number(ch);
    }
    this.number.lastIndex = this.index;
    const value = Number(this.number.exec(this.d)?.[0]);
    if (!Number.isFinite(value)) invalid(`第 ${this.index + 1} 位需要有限数值`);
    this.index = this.number.lastIndex;
    return value;
  }
}

function bezier(from: Point, a: Point, b: Point, to: Point) {
  return (t: number) => {
    const s = 1 - t;
    const v = s ** 3;
    const w = 3 * t * s * s;
    const u = 3 * t * t * s;
    const z = t ** 3;
    return {
      x: v * from.x + w * a.x + u * b.x + z * to.x,
      y: v * from.y + w * a.y + u * b.y + z * to.y,
    };
  };
}

/** 把 SVG 端点参数转成单位圆上的有向角，再按椭圆半径和轴旋转映回画布。 */
function arc(
  from: Point,
  to: Point,
  args: { rx: number; ry: number; rotation: number; large: number; sweep: number },
) {
  const { rx, ry, rotation, large, sweep } = args;
  if (rx < 0 || ry < 0) invalid('圆弧半径不能为负');
  if (!rx || !ry || (from.x === to.x && from.y === to.y)) return undefined;
  const radians = ((rotation % 360) * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const dx = (from.x - to.x) / 2;
  const dy = (from.y - to.y) / 2;
  const x = (cos * dx + sin * dy) / rx;
  const y = (-sin * dx + cos * dy) / ry;
  const halfChord = Math.hypot(x, y);
  if (!Number.isFinite(halfChord) || !halfChord) invalid('圆弧坐标超出计算范围');
  // 半弦过长时按 SVG 规则同比放大半径，此时弦中点就是圆心。
  const scale = Math.max(1, halfChord);
  const offset = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, 1 - halfChord ** 2));
  const cx = offset * (y / halfChord);
  const cy = -offset * (x / halfChord);
  const start = Math.atan2(y / scale - cy, x / scale - cx);
  const short = 2 * Math.asin(Math.min(1, halfChord));
  const delta = (sweep ? 1 : -1) * (large ? 2 * Math.PI - short : short);
  return {
    steps: Math.ceil((Math.abs(delta) * 512) / Math.PI),
    at(t: number) {
      const theta = start + delta * t;
      const a = rx * scale * (cx + Math.cos(theta));
      const b = ry * scale * (cy + Math.sin(theta));
      return { x: from.x - dx + cos * a - sin * b, y: from.y - dy + sin * a + cos * b };
    },
  };
}

class PathBuilder {
  private readonly vertices: Vertex[] = [];
  private readonly contours: Contour[] = [];
  private current: Point = { x: 0, y: 0 };
  private distance = 0;
  private smooth: { family: 'S' | 'T'; control: Point } | undefined;

  private add(point: Point, move = false, curve?: Vertex['curve']) {
    if (this.vertices.length >= 131072) invalid('展平后的点数超过上限');
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) invalid('坐标超出计算范围');
    if (move) {
      const first = this.vertices.length;
      this.contours.push({ first, last: first, closed: false });
    } else {
      const contour = this.contours.at(-1);
      if (!contour) invalid('必须以 M 或 m 开始');
      if (contour.closed) this.add(this.current, true);
      const length = Math.hypot(point.x - this.current.x, point.y - this.current.y);
      if (length === 0) return;
      this.distance += length;
      if (!Number.isFinite(this.distance)) invalid('长度超出计算范围');
    }
    const active = this.contours.at(-1);
    if (active) active.last = this.vertices.length;
    this.vertices.push({
      x: point.x,
      y: point.y,
      distance: this.distance,
      ...(curve ? { curve } : {}),
    });
    this.current = point;
  }

  private close() {
    const contour = this.contours.at(-1);
    if (!contour || contour.closed) return;
    const first = this.vertices[contour.first];
    if (first) this.add(first);
    contour.closed = true;
  }

  private curve(to: Point, at: (t: number) => Point, steps = 128) {
    // 固定细分与画布缩放、帧号无关，末点直接用指令坐标避免闭合缝隙。
    for (let step = 1; step <= steps; step++) {
      this.add(step === steps ? to : at(step / steps), false, { at, step, steps });
    }
  }

  private draw(reader: PathReader, command: string) {
    const op = command.toUpperCase();
    const from = this.current;
    const relative = op !== command;
    const x = () => reader.read() + (relative ? from.x : 0);
    const y = () => reader.read() + (relative ? from.y : 0);
    const point = () => ({ x: x(), y: y() });
    const smooth = this.smooth;
    this.smooth = undefined;
    const reflected =
      smooth?.family === op
        ? { x: 2 * from.x - smooth.control.x, y: 2 * from.y - smooth.control.y }
        : from;
    switch (op) {
      case 'M':
        return this.add(point(), true);
      case 'L':
        return this.add(point());
      case 'H':
        return this.add({ x: x(), y: from.y });
      case 'V':
        return this.add({ x: from.x, y: y() });
      case 'Z':
        return this.close();
      case 'A': {
        const args = {
          rx: reader.read(),
          ry: reader.read(),
          rotation: reader.read(),
          large: reader.read(true),
          sweep: reader.read(true),
        };
        const to = point();
        const segment = arc(from, to, args);
        return segment ? this.curve(to, segment.at, segment.steps) : this.add(to);
      }
      case 'C':
      case 'S': {
        const a = op === 'C' ? point() : reflected;
        const b = point();
        this.smooth = { family: 'S', control: b };
        const to = point();
        return this.curve(to, bezier(from, a, b, to));
      }
      default: {
        const a = op === 'Q' ? point() : reflected;
        this.smooth = { family: 'T', control: a };
        const to = point();
        this.curve(to, (t) => {
          const s = 1 - t;
          return {
            x: s * s * from.x + 2 * s * t * a.x + t * t * to.x,
            y: s * s * from.y + 2 * s * t * a.y + t * t * to.y,
          };
        });
      }
    }
  }

  build(d: string): PathTable {
    if (typeof d !== 'string' || !/^[ \n\r\t]*[Mm]/.test(d)) invalid('必须以 M 或 m 开始');
    const reader = new PathReader(d);
    let repeat = '';
    for (let command = reader.command(repeat); command; command = reader.command(repeat)) {
      this.draw(reader, command);
      const previous = command.toUpperCase();
      repeat = command;
      if (previous === 'M') repeat = command === 'M' ? 'L' : 'l';
      if (previous === 'Z') repeat = '';
    }
    return { vertices: this.vertices, contours: this.contours, length: this.distance };
  }
}

/** 每次解析独立持有游标和控制点，非法指令不会污染后续帧。 */
export function parsePath(d: string): PathTable {
  return new PathBuilder().build(d);
}
