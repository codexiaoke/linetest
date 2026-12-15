/**
 * 内置零依赖 24×24 极简线性矢量图标库（48 枚常用技术与叙事图标）。
 * - 所有图标统一使用纯 SVG Path 命令表达，既可由 SVG 自定义画面通过 `ctx.icon()` 零拷贝内联，
 *   也可由 Canvas 2D 自定义画面通过 `ctx.drawIcon()` 直接光栅化；
 * - 全部纯确定性计算，零外部依赖、零网络访问、零许可证传染风险。
 */

/** 内置 48 枚矢量图标路径表（24×24 坐标网格，默认 1.9px 线性描边）。 */
export const VECTOR_ICONS = Object.freeze({
  cpu: [
    'M7 7h10v10H7z',
    'M10 10h4v4h-4z',
    'M9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4',
  ],
  gpu: [
    'M3 7h17a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H3V7z',
    'M3 5v14',
    'M9.5 11.5m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0',
    'M16 11.5m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
    'M7 16v3M11 16v3M15 16v3',
  ],
  memory: [
    'M6 4h12a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z',
    'M8.5 8h7M8.5 12h7M8.5 16h7',
    'M3 8h2M3 12h2M3 16h2M19 8h2M19 12h2M19 16h2',
  ],
  database: [
    'M5 6c0 1.66 3.13 3 7 3s7-1.34 7-3s-3.13-3-7-3s-7 1.34-7 3z',
    'M5 6v12c0 1.66 3.13 3 7 3s7-1.34 7-3V6',
    'M5 12c0 1.66 3.13 3 7 3s7-1.34 7-3',
  ],
  server: [
    'M4 5h16a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z',
    'M4 13h16a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1z',
    'M7 8h.01M7 16h.01M11 8h6M11 16h6',
  ],
  cloud: ['M7 18h10a4 4 0 0 0 .8-7.92A5.5 5.5 0 0 0 7.2 8.6A3.8 3.8 0 0 0 7 18z'],
  network: [
    'M12 5m-2.2 0a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0-4.4 0',
    'M6 18m-2.2 0a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0-4.4 0',
    'M18 18m-2.2 0a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0-4.4 0',
    'M10.7 6.9L7.3 16.1M13.3 6.9l3.4 9.2M8.2 18h7.6',
  ],
  globe: [
    'M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0-18 0',
    'M3.5 9h17M3.5 15h17',
    'M12 3a13 13 0 0 0 0 18M12 3a13 13 0 0 1 0 18',
  ],
  code: ['M8 7l-5 5l5 5', 'M16 7l5 5l-5 5', 'M13.5 5l-3 14'],
  terminal: [
    'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z',
    'M7 10l3 2.5L7 15',
    'M12 15h5',
  ],
  git: [
    'M7 6m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
    'M7 18m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
    'M17 9m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
    'M7 8v8M17 11c0 3-3 5-8 5',
  ],
  layers: ['M12 3l9 4.5l-9 4.5l-9-4.5z', 'M3 12l9 4.5l9-4.5', 'M3 16.5L12 21l9-4.5'],
  workflow: [
    'M4 4h6v5H4z',
    'M14 9.5h6v5h-6z',
    'M4 15h6v5H4z',
    'M10 6.5h2a2 2 0 0 1 2 2v1M14 14.5v1a2 2 0 0 1-2 2h-2',
  ],
  spark: ['M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z', 'M19 4v3M17.5 5.5h3'],
  brain: [
    'M12 5a3.5 3.5 0 0 0-6.5 1.8A3.2 3.2 0 0 0 4 12a3.3 3.3 0 0 0 2 5.9A3.5 3.5 0 0 0 12 19V5z',
    'M12 5a3.5 3.5 0 0 1 6.5 1.8A3.2 3.2 0 0 1 20 12a3.3 3.3 0 0 1-2 5.9A3.5 3.5 0 0 1 12 19',
    'M8.5 10c1 0 1.5.7 1.5 1.5M15.5 10c-1 0-1.5.7-1.5 1.5',
  ],
  bot: [
    'M12 3v3',
    'M5 8h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z',
    'M9 13h.01M15 13h.01M9.5 16h5',
  ],
  bolt: ['M13 3L4.5 13.5H12L11 21l8.5-10.5H12z'],
  rocket: [
    'M14 4c3 0 6 0 6 0s0 3-1.5 6.5L12 17l-5-5l6.5-6.5C15.5 4.5 14 4 14 4z',
    'M7 12l-3 1l2 4l4-2M12 17l-1 3l4-2l-1-3',
    'M14.5 9.5h.01',
  ],
  shield: ['M12 3l7 3v5.5c0 4.6-3 7.8-7 9.5c-4-1.7-7-4.9-7-9.5V6z'],
  lock: [
    'M6 11h12a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z',
    'M8 11V8a4 4 0 0 1 8 0v3',
  ],
  key: ['M8 12m-4 0a4 4 0 1 0 8 0a4 4 0 1 0-8 0', 'M12 12h9M17 12v3M20 12v2.5'],
  search: ['M10.5 10.5m-6.5 0a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0-13 0', 'M15.3 15.3L20.5 20.5'],
  chart: ['M4 19h16', 'M7 16v-5M12 16V7M17 16v-8'],
  trending: ['M3.5 16.5l5.5-5.5l4 4l7.5-7.5', 'M15.5 7.5h5v5'],
  clock: ['M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0-18 0', 'M12 7v5l3.5 2'],
  timer: [
    'M10 3h4M12 3v3',
    'M12 13.5m-7.5 0a7.5 7.5 0 1 0 15 0a7.5 7.5 0 1 0-15 0',
    'M12 13.5l3-3',
  ],
  gauge: [
    'M4.5 17a8.5 8.5 0 1 1 15 0',
    'M12 14l4-4.5',
    'M12 14m-1.2 0a1.2 1.2 0 1 0 2.4 0a1.2 1.2 0 1 0-2.4 0',
  ],
  play: ['M7 5.5l12 6.5l-12 6.5z'],
  mic: ['M9 7a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0z', 'M6 11a6 6 0 0 0 12 0', 'M12 17v4M8.5 21h7'],
  video: [
    'M4 7h10a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 14 17H4a1.5 1.5 0 0 1-1.5-1.5v-7A1.5 1.5 0 0 1 4 7z',
    'M15.5 10.5l5-3v9l-5-3z',
  ],
  image: [
    'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z',
    'M4 16l4.5-4.5L12 15l3-3l5 4',
    'M9 9.5m-1.2 0a1.2 1.2 0 1 0 2.4 0a1.2 1.2 0 1 0-2.4 0',
  ],
  file: ['M6 3h8l4 4v14H6z', 'M14 3v4h4', 'M9 12h6M9 16h6'],
  folder: ['M3 7a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z'],
  check: ['M5 12.5l4.5 4.5L19.5 7'],
  alert: ['M12 4L3 19h18z', 'M12 9.5v4.5M12 16.8h.01'],
  info: ['M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0-18 0', 'M12 11v5M12 8h.01'],
  arrow_right: ['M4 12h16', 'M14 6l6 6l-6 6'],
  arrow_up: ['M12 20V4', 'M6 10l6-6l6 6'],
  arrow_down: ['M12 4v16', 'M6 14l6 6l6-6'],
  refresh: [
    'M20 11a8 8 0 0 0-14.5-4.5L4 8',
    'M4 4v4h4',
    'M4 13a8 8 0 0 0 14.5 4.5L20 16',
    'M20 20v-4h-4',
  ],
  user: ['M12 8m-3.5 0a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0', 'M5 19.5a7 7 0 0 1 14 0'],
  users: [
    'M9.5 8.5m-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
    'M4 19a5.5 5.5 0 0 1 11 0',
    'M16.5 9.5a2.5 2.5 0 1 0 0-5',
    'M20.5 19a4.5 4.5 0 0 0-3.5-4.4',
  ],
  message: ['M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9l-4.5 3v-3H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z'],
  mail: ['M4 6h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1z', 'M4 7l8 6l8-6'],
  star: ['M12 3.5l2.6 5.3l5.9.85l-4.25 4.15l1 5.85L12 16.9l-5.25 2.75l1-5.85L3.5 9.65l5.9-.85z'],
  target: [
    'M12 12m-8.5 0a8.5 8.5 0 1 0 17 0a8.5 8.5 0 1 0-17 0',
    'M12 12m-5 0a5 5 0 1 0 10 0a5 5 0 1 0-10 0',
    'M12 12m-1.5 0a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0',
  ],
  flag: ['M6 4v17', 'M6 5h12l-2.5 4.5L18 14H6'],
  trophy: [
    'M8 4h8v5a4 4 0 0 1-8 0z',
    'M8 6H5a2 2 0 0 0 0 4h3M16 6h3a2 2 0 0 1 0 4h-3',
    'M12 13v4M8.5 20h7M10 17h4',
  ],
} as const satisfies Record<string, readonly string[]>);

/** 内置矢量图标名称联合类型。 */
export type VectorIconName = keyof typeof VECTOR_ICONS;

/** 内置 48 枚矢量图标名称只读清单，供自定义画面与脚本索引。 */
export const VECTOR_ICON_NAMES: readonly VectorIconName[] = Object.freeze(
  Object.keys(VECTOR_ICONS) as VectorIconName[],
);

/** SVG 矢量图标内联渲染选项。 */
export interface VectorIconSvgOptions {
  readonly x?: number | undefined;
  readonly y?: number | undefined;
  readonly size?: number | undefined;
  readonly color?: string | undefined;
  readonly strokeWidth?: number | undefined;
  readonly opacity?: number | undefined;
  readonly fill?: string | undefined;
  /** 为 true 时把 `(x, y)` 视为图标中心点而非左上角。 */
  readonly center?: boolean | undefined;
}

/** Canvas 2D 矢量图标绘制选项。 */
export interface VectorIconCanvasOptions {
  readonly color?: string | undefined;
  readonly strokeWidth?: number | undefined;
  readonly opacity?: number | undefined;
  readonly fill?: string | undefined;
  /** 为 true 时把 `(x, y)` 视为图标中心点而非左上角。 */
  readonly center?: boolean | undefined;
}

function safeAttr(value: string, fallback: string): string {
  const trimmed = value.trim();
  // 仅允许安全 CSS 颜色字面量（十六进制、rgb/rgba/hsl、具名色或 currentColor/none），拦截注入片段与 url()。
  if (!trimmed || /url\s*\(/i.test(trimmed) || !/^[#a-zA-Z0-9(),.%\s-]+$/.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function resolvePaths(name: string): readonly string[] {
  if (Object.hasOwn(VECTOR_ICONS, name)) {
    return VECTOR_ICONS[name as VectorIconName];
  }
  return VECTOR_ICONS.spark;
}

/**
 * 将指定内置矢量图标渲染为可直接嵌入自定义画面 SVG 的 `<g>` 片段；
 * 未知图标名自动平滑回退为 `spark`，避免单帧渲染崩溃。
 */
export function renderVectorIconSvg(
  name: VectorIconName | (string & {}),
  options: VectorIconSvgOptions = {},
): string {
  const size = Math.max(1, finiteOr(options.size, 24));
  const rawX = finiteOr(options.x, 0);
  const rawY = finiteOr(options.y, 0);
  const x = options.center ? rawX - size / 2 : rawX;
  const y = options.center ? rawY - size / 2 : rawY;
  const scale = size / 24;
  const color = safeAttr(options.color ?? 'currentColor', 'currentColor');
  const fill = safeAttr(options.fill ?? 'none', 'none');
  const strokeWidth = Math.max(0.2, finiteOr(options.strokeWidth, 1.9));
  const opacity = Math.max(0, Math.min(1, finiteOr(options.opacity, 1)));
  const paths = resolvePaths(name)
    .map((d) => `<path d="${d}"/>`)
    .join('');
  const opacityAttr = opacity < 1 ? ` opacity="${opacity.toFixed(3)}"` : '';
  return `<g transform="translate(${x.toFixed(2)} ${y.toFixed(2)}) scale(${scale.toFixed(4)})" fill="${fill}" stroke="${color}" stroke-width="${strokeWidth.toFixed(2)}" stroke-linecap="round" stroke-linejoin="round"${opacityAttr}>${paths}</g>`;
}

type DrawVectorIconCanvasArgs = [
  ctx2d: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  name: VectorIconName | (string & {}),
  x: number,
  y: number,
  size: number,
  options?: VectorIconCanvasOptions,
];

function strokeCanvasPaths(
  ctx2d: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  paths: readonly string[],
  shouldFill: boolean,
): void {
  if (typeof Path2D !== 'function') return;
  for (const d of paths) {
    const path = new Path2D(d);
    if (shouldFill) ctx2d.fill(path);
    ctx2d.stroke(path);
  }
}

/**
 * 在 Canvas 2D 渲染上下文中按坐标与尺寸绘制指定内置矢量图标；
 * 自动隔离 `save/restore` 状态，不影响外部画笔、透明度与变换矩阵。
 */
export function drawVectorIconCanvas(...args: DrawVectorIconCanvasArgs): void {
  const [ctx2d, name, x, y, size, options = {}] = args;
  const safeSize = Math.max(1, finiteOr(size, 24));
  const drawX = options.center ? finiteOr(x, 0) - safeSize / 2 : finiteOr(x, 0);
  const drawY = options.center ? finiteOr(y, 0) - safeSize / 2 : finiteOr(y, 0);
  const scale = safeSize / 24;
  const strokeWidth = Math.max(0.2, finiteOr(options.strokeWidth, 1.9));
  const opacity = Math.max(0, Math.min(1, finiteOr(options.opacity, 1)));
  const paths = resolvePaths(name);
  const shouldFill = Boolean(options.fill && options.fill !== 'none');

  ctx2d.save();
  try {
    ctx2d.translate(drawX, drawY);
    ctx2d.scale(scale, scale);
    ctx2d.globalAlpha *= opacity;
    ctx2d.lineCap = 'round';
    ctx2d.lineJoin = 'round';
    ctx2d.lineWidth = strokeWidth;
    if (options.color) ctx2d.strokeStyle = options.color;
    if (shouldFill && options.fill) ctx2d.fillStyle = options.fill;
    strokeCanvasPaths(ctx2d, paths, shouldFill);
  } finally {
    ctx2d.restore();
  }
}
