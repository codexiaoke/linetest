import { FILM_FONT_STACKS } from '@linetest/contracts';
import { escapeMarkup } from '../core/escape-markup.js';
import { textEm } from '../core/geometry.js';
import { clamp } from '../motion/math-sampling.js';
import { project3D } from '../motion/motion-toolkit.js';
import type {
  ScenePackDefinition,
  ScenePackWidgetContext,
  ScenePackWidgetRenderer,
} from './types.js';

const GOLD = '#f2cb7a';
const CYAN = '#66e6eb';
const JADE = '#63e5ba';
const TEXT = '#e7f4ff';
const SOFT = '#9cbbcb';
const TAU = 2 * Math.PI;

function string(value: unknown, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

function number(value: unknown, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function color(value: unknown, fallback: string) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
}

interface LabelStyle {
  readonly y: number;
  readonly maxFont: number;
  readonly ink: string;
  readonly serif?: true;
  readonly weight?: number;
}

function label(context: ScenePackWidgetContext, value: string, style: LabelStyle) {
  if (!value) return '';
  const font = Math.min(style.maxFont, 352 / Math.max(1, textEm(value)));
  const id = context.theme.fontFamily;
  const family = Object.hasOwn(FILM_FONT_STACKS, id)
    ? FILM_FONT_STACKS[id]
    : style.serif
      ? 'serif'
      : 'system-ui, sans-serif';
  return `<text x="210" y="${style.y}" text-anchor="middle" dominant-baseline="central" font-family="${family}" font-size="${font}" font-weight="${style.weight ?? 500}" fill="${style.ink}">${escapeMarkup(value)}</text>`;
}

function card(context: ScenePackWidgetContext, accent: string, body: string) {
  return `<svg data-pack="cosmic_scifi" width="${context.width}" height="${context.height}" viewBox="0 0 420 300" preserveAspectRatio="xMidYMid meet">
  <path d="M28 7H380L413 40V272L392 293H40L7 260V28Z" fill="#070f1d" stroke="${accent}" stroke-opacity=".36"/>
  <path d="M29 16H376L404 44V268L388 284H44L16 256V32Z" fill="#142839" fill-opacity=".38" stroke="${accent}" stroke-opacity=".14"/>
  <path d="M18 61V33L34 17H73M347 283H387L403 267V240" fill="none" stroke="${GOLD}" stroke-width="2" opacity=".78"/>
  <path d="M34 268H94M326 32H380M99 268h6M315 32h6" stroke="${accent}" opacity=".34"/>
  ${body}</svg>`;
}

type Point3D = readonly [x: number, y: number, z: number];

function projectedLine(points: readonly Point3D[], options: Parameters<typeof project3D>[3]) {
  return points
    .map(([x, y, z], index) => {
      const p = project3D(x, y, z, options);
      return `${index ? 'L' : 'M'}${p.x.toFixed(2)} ${p.y.toFixed(2)}`;
    })
    .join('');
}

function wire(d: string, accent: string, opacity: number, width = 1) {
  return `<path d="${d}" fill="none" stroke="${accent}" stroke-width="${width}" stroke-opacity="${opacity}"/>`;
}

const wireSphere: ScenePackWidgetRenderer = ({ params, label: widgetLabel }, ctx) => {
  const mode = string(params.colorMode);
  const ink = mode === 'gold' ? GOLD : mode === 'blue' ? '#7da9ff' : CYAN;
  const speed = clamp(number(params.rotSpeed, 0.032), -1, 1);
  const options = {
    cx: 210,
    cy: 125,
    fov: 391,
    distance: 4.5,
    rotX: 0.35,
    rotY: (ctx.frame * speed) % TAU,
    rotZ: -0.19,
  };
  const longitude = Array.from({ length: 12 }, (_, i) => {
    const azimuth = (i * TAU) / 12;
    const points = Array.from({ length: 25 }, (_, j): Point3D => {
      const elevation = (j * Math.PI) / 24;
      return [
        Math.sin(elevation) * Math.cos(azimuth),
        Math.cos(elevation),
        Math.sin(elevation) * Math.sin(azimuth),
      ];
    });
    return wire(projectedLine(points, options), ink, 0.55);
  });
  const latitude = Array.from({ length: 7 }, (_, i) => {
    const elevation = ((i + 1) * Math.PI) / 8;
    const points = Array.from({ length: 41 }, (_, j): Point3D => {
      const azimuth = (j * TAU) / 40;
      return [
        Math.sin(elevation) * Math.cos(azimuth),
        Math.cos(elevation),
        Math.sin(elevation) * Math.sin(azimuth),
      ];
    });
    return wire(projectedLine(points, options), i === 3 ? GOLD : ink, i === 3 ? 0.82 : 0.42);
  });
  return card(
    ctx,
    ink,
    `<circle cx="210" cy="125" r="101" fill="${ink}" fill-opacity=".045" stroke="${ink}" stroke-opacity=".22" stroke-dasharray="2 8"/><ellipse cx="210" cy="125" rx="124" ry="40" transform="rotate(-22 210 125)" fill="none" stroke="${GOLD}" stroke-opacity=".32"/>
    ${longitude.join('')}${latitude.join('')}${label(ctx, string(params.label, widgetLabel), { y: 232, maxFont: 24, ink: TEXT, weight: 650 })}${label(ctx, string(params.sublabel), { y: 261, maxFont: 15, ink: SOFT })}`,
  );
};

function dialPoint(radius: number, ratio: number) {
  const angle = Math.PI * (1 - ratio);
  return `${210 + radius * Math.cos(angle)} ${176 - radius * Math.sin(angle)}`;
}

const dialGauge: ScenePackWidgetRenderer = ({ params, label: widgetLabel }, ctx) => {
  const safe = clamp(number(params.safeRatio, 0.73));
  // 指针以度为单位从左到右扫过半圆，未指定角度时沿进度渐入。
  const needle = clamp(number(params.needleAngle, ctx.progress * 180) / 180);
  const arc = (spec: { radius: number; from: number; to: number; ink: string }) =>
    wire(
      `M${dialPoint(spec.radius, spec.from)} A${spec.radius} ${spec.radius} 0 0 1 ${dialPoint(spec.radius, spec.to)}`,
      spec.ink,
      0.84,
      6,
    );
  const ticks = Array.from({ length: 21 }, (_, i) =>
    wire(
      `M${dialPoint(i % 5 === 0 ? 85 : 90, i / 20)} L${dialPoint(97, i / 20)}`,
      i / 20 > safe ? GOLD : CYAN,
      0.8,
      i % 5 === 0 ? 2 : 1,
    ),
  ).join('');
  const needleColor = needle > safe ? GOLD : CYAN;
  return card(
    ctx,
    GOLD,
    `${label(ctx, string(params.title, widgetLabel), { y: 47, maxFont: 21, ink: TEXT, weight: 650 })}
    ${arc({ radius: 105, from: 0, to: safe, ink: CYAN })}${arc({ radius: 105, from: safe, to: 1, ink: GOLD })}${ticks}
    ${wire(`M210 176 L${dialPoint(84, needle)}`, needleColor, 0.85, 6)}<circle cx="210" cy="176" r="11" fill="#162638" stroke="${needleColor}" stroke-width="2"/>
    ${label(ctx, `${Math.round(needle * 100)}%`, { y: 209, maxFont: 26, ink: needleColor, weight: 700 })}${label(ctx, string(params.warningText), { y: 247, maxFont: 15, ink: needle > safe ? GOLD : SOFT })}`,
  );
};

const terrainPeak: ScenePackWidgetRenderer = ({ params, label: widgetLabel }, ctx) => {
  const ink = color(params.accentColor, JADE);
  const options = {
    cx: 210,
    cy: 151,
    fov: 455,
    distance: 5.5,
    rotX: 0.58,
    rotY: -0.42 + 0.26 * ctx.progress,
  };
  const point = (x: number, z: number): Point3D => {
    const peak = 1.38 * Math.exp(-2.4 * ((x - 0.16) ** 2 + (z + 0.28) ** 2));
    const ridge = 0.55 * Math.exp(-1.8 * ((x + 0.8) ** 2 + (z - 0.6) ** 2));
    return [x, peak + ridge + 0.065 * Math.sin(5 * x + 3 * z) - 0.42, z];
  };
  const grid = Array.from({ length: 17 }, (_, index) => -1.45 + (2.9 * index) / 16);
  const mesh = grid
    .flatMap((line, index) => [
      wire(
        projectedLine(
          grid.map((x) => point(x, line)),
          options,
        ),
        ink,
        index % 4 === 0 ? 0.85 : 0.44,
      ),
      wire(
        projectedLine(
          grid.map((z) => point(line, z)),
          options,
        ),
        ink,
        index % 4 === 0 ? 0.85 : 0.44,
      ),
    ])
    .join('');
  const peak = project3D(...point(0.16, -0.28), options);
  return card(
    ctx,
    ink,
    `${mesh}<circle cx="${peak.x}" cy="${peak.y}" r="7" fill="none" stroke="${GOLD}" stroke-opacity=".68"/><circle cx="${peak.x}" cy="${peak.y}" r="2.5" fill="${GOLD}"/>${label(ctx, string(params.title, widgetLabel), { y: 238, maxFont: 22, ink: TEXT, weight: 650 })}${label(ctx, string(params.subtitle), { y: 263, maxFont: 14, ink: SOFT })}`,
  );
};

const formulaCard: ScenePackWidgetRenderer = ({ params, label: widgetLabel }, ctx) => {
  const ink = color(params.accentColor, GOLD);
  return card(
    ctx,
    ink,
    `<path d="M41 85L56 70H364L379 85V215L364 230H56L41 215Z" fill="${ink}" fill-opacity=".07" stroke="${ink}" stroke-opacity=".28"/>
    ${wire('M41 113V85L56 70H83M337 230H364L379 215V187', ink, 0.94, 2)}
    ${wire('M91 192H329', ink, 0.34)}
    ${label(ctx, string(params.eyebrow, widgetLabel), { y: 102, maxFont: 16, ink, weight: 700 })}
    ${label(ctx, string(params.formula), { y: 153, maxFont: 46, ink: TEXT, serif: true })}
    ${label(ctx, string(params.caption), { y: 257, maxFont: 15, ink: SOFT })}`,
  );
};

/** 内置暗夜鎏金原语使用解析几何和片段进度生成图形，无环境状态。 */
export const cosmicScifiPack = {
  packId: 'cosmic_scifi',
  widgets: {
    wire_sphere: wireSphere,
    dial_gauge: dialGauge,
    terrain_peak: terrainPeak,
    formula_card: formulaCard,
  },
} satisfies ScenePackDefinition;
