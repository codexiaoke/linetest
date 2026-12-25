import type { TransitionSpec } from '@linetest/contracts';
import type { Box, FrameLayer, FrameViewport, PreparedClip } from '../core/frame-types.js';
import { mix } from '../motion/math-sampling.js';

export interface TransitionFrame {
  spec: Readonly<TransitionSpec>;
  from: PreparedClip;
  to: PreparedClip;
  progress: number;
  exposureTravel: number;
}

function smooth(x: number): number {
  const u = Math.max(0, Math.min(1, x));
  return u * u * (3 - 2 * u);
}

/**
 * 像素粗切（coarse_cut）：前镜按对数网格逐步粗化，在最粗处硬切到后镜再逐步恢复清晰。
 * 两镜永不半透明叠加，彻底避免跨景别叠化重影。
 */
export function applyCoarseCutTransition(
  t: TransitionFrame,
  from: FrameLayer,
  to: FrameLayer,
  view: FrameViewport,
): void {
  const p = Math.max(0, Math.min(1, t.progress));
  const peak = 0.45;
  const maxCell = Math.max(8, Math.round(Math.min(view.widthPx, view.heightPx) * 0.045));
  if (p < peak) {
    to.opacity = 0;
    const u = smooth(p / peak);
    const cell = Math.max(1, Math.round(2 ** (u * Math.log2(maxCell))));
    if (cell > 1) from.transitionPixelate = cell;
    return;
  }
  from.opacity = 0;
  const u = smooth((1 - p) / (1 - peak));
  const cell = Math.max(1, Math.round(2 ** (u * Math.log2(maxCell))));
  if (cell > 1) to.transitionPixelate = cell;
}

/**
 * 中缝劈开（split_seam）：沿画面中线以轻微弧度向两侧拉开露出原生比例的后镜。
 * `direction` 为 `up`/`down` 时沿水平中线上下拉开，缺省沿竖直中线左右拉开。
 */
export function applySplitSeamTransition(
  t: TransitionFrame,
  from: FrameLayer,
  to: FrameLayer,
  view: FrameViewport,
): void {
  const p = Math.max(0, Math.min(1, t.progress));
  const open = smooth(p);
  const { widthPx: w, heightPx: h } = view;
  const vertical = t.spec.direction === 'up' || t.spec.direction === 'down';
  const bend = 4 * open * (1 - open);
  if (vertical) {
    const cy = h / 2;
    const half = (h / 2) * open;
    const bow = Math.min(h * 0.08, half * 0.35) * bend;
    const yTop = Math.max(0, cy - half);
    const yBot = Math.min(h, cy + half);
    to.transitionClipPath =
      `M0 ${yTop} Q${w / 2} ${Math.max(0, yTop - bow)} ${w} ${yTop} ` +
      `L${w} ${yBot} Q${w / 2} ${Math.min(h, yBot + bow)} 0 ${yBot} Z`;
  } else {
    const cx = w / 2;
    const half = (w / 2) * open;
    const bow = Math.min(w * 0.08, half * 0.35) * bend;
    const xLeft = Math.max(0, cx - half);
    const xRight = Math.min(w, cx + half);
    to.transitionClipPath =
      `M${xLeft} 0 Q${Math.max(0, xLeft - bow)} ${h / 2} ${xLeft} ${h} ` +
      `L${xRight} ${h} Q${Math.min(w, xRight + bow)} ${h / 2} ${xRight} 0 Z`;
  }
  from.transitionScale *= mix(1, 1.03, open);
}

const BAND_DELAYS = [0.35, 0, 0.55, 0.15, 0.8] as const;

/**
 * 百叶错峰（moving_bands）：将画面切分为 5 条带状区域错峰扫入，配轻微方向模糊。
 * 适合表格、列表、分镜墙等具有明显行列结构的画面切换。
 */
export function applyMovingBandsTransition(
  t: TransitionFrame,
  _from: FrameLayer,
  to: FrameLayer,
  view: FrameViewport,
): void {
  const p = Math.max(0, Math.min(1, t.progress));
  const { widthPx: w, heightPx: h } = view;
  const direction = t.spec.direction ?? 'left';
  const horizontal = direction === 'left' || direction === 'right';
  const reverse = direction === 'left' || direction === 'up';
  const lag = 0.42;
  const count = BAND_DELAYS.length;
  const rects: Box[] = [];
  let maxSpeed = 0;
  for (let i = 0; i < count; i++) {
    const delay = BAND_DELAYS[i] ?? 0;
    const raw = (p - lag * delay) / (1 - lag);
    if (raw <= 0) continue;
    const u = smooth(raw);
    if (raw < 1) maxSpeed = Math.max(maxSpeed, 4 * u * (1 - u));
    if (horizontal) {
      const y0 = Math.floor((h * i) / count);
      const y1 = Math.floor((h * (i + 1)) / count);
      const width = w * u;
      rects.push({ x: reverse ? w - width : 0, y: y0, width, height: y1 - y0 });
    } else {
      const x0 = Math.floor((w * i) / count);
      const x1 = Math.floor((w * (i + 1)) / count);
      const height = h * u;
      rects.push({ x: x0, y: reverse ? h - height : 0, width: x1 - x0, height });
    }
  }
  to.transitionClipRects = rects;
  if (maxSpeed > 0.05) {
    const blurPx = Math.round(Math.min(w, h) * 0.012 * maxSpeed);
    if (blurPx > 0) to.transitionBlur = horizontal ? { x: blurPx, y: 0 } : { x: 0, y: blurPx };
  }
}
