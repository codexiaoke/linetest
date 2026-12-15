import type { AspectRatio, NewsProductOverlayId, NormalizedRect } from '@linetest/contracts';
import { safeArea, textEm } from '../core/geometry.js';
import { clamp } from '../motion/math-sampling.js';
import { computeSubtitleOccupiedBounds } from '../subtitles/subtitles.js';

/** box 是含引线和脉冲的最大占用框，panel 是文字底板。坐标都相对整幅画面归一化。 */
type OverlayLayout = {
  box: NormalizedRect;
  panel: NormalizedRect;
  quoteLines?: number;
  point?: { x: number; y: number };
};

interface CanvasFrame {
  readonly portrait: boolean;
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

function normalizeRect(frame: CanvasFrame, r: { x: number; y: number; w: number; h: number }) {
  return {
    x: r.x / frame.width,
    y: r.y / frame.height,
    width: r.w / frame.width,
    height: r.h / frame.height,
  };
}

function buildCanvasFrame(aspectRatio: AspectRatio): CanvasFrame {
  const portrait = aspectRatio === '9:16';
  const width = portrait ? 1080 : 1920;
  const height = portrait ? 1920 : 1080;
  const view = { widthPx: width, heightPx: height, aspectRatio };
  const safe = safeArea(view);
  return {
    portrait,
    width,
    height,
    left: safe.x + 12,
    right: safe.x + safe.width - 12,
    top: safe.y + 20,
    bottom:
      Math.min(height * (portrait ? 0.8 : 0.82), computeSubtitleOccupiedBounds(view).topPx) - 24,
  };
}

function placeCard(
  frame: CanvasFrame,
  id: NewsProductOverlayId,
  placement: string,
  size: { w: number; h: number },
): OverlayLayout {
  let x = frame.left;
  let y = frame.height * 0.44 - size.h / 2;
  if (placement.endsWith('right')) x = frame.right - size.w;
  if (placement.startsWith('top_')) y = frame.top;
  if (placement === 'center' || placement === 'lower_third') {
    x = (frame.left + frame.right - size.w) / 2;
  }
  if (placement === 'center') y = (frame.height - size.h) / 2;
  if (placement === 'bottom_right' || placement === 'lower_third' || id === 'overlay_news_ticker') {
    y = frame.bottom - size.h;
  }
  const box = normalizeRect(frame, { x, y, w: size.w, h: size.h });
  return { box, panel: box };
}

function partCalloutLayout(
  frame: CanvasFrame,
  props: Readonly<Record<string, unknown>>,
): OverlayLayout {
  const em = (key: string) => textEm(String(props[key] ?? ''));
  // 只有锚点落入平台或字幕保留区时才向内收，保留脉冲的最大半径。
  const radius = 24;
  const px = clamp(Number(props.x) * frame.width, frame.left + radius, frame.right - radius);
  const py = clamp(Number(props.y) * frame.height, frame.top + radius, frame.bottom - radius);
  const toRight = px <= (frame.left + frame.right) / 2;
  const space = toRight ? frame.right - px : px - frame.left;
  const w = Math.min(space - 76, Math.max(232, 34 * em('title') + 60, 24 * em('detail') + 60));
  const h = props.detail ? 126 : 82;
  const distance = Math.min(space - w, frame.portrait ? 166 : 242);
  const x = toRight ? px + distance : px - distance - w;
  const y = py + (py > (frame.top + frame.bottom) / 2 ? -h - 54 : 54);
  const x0 = Math.min(x, px - radius);
  const y0 = Math.min(y, py - radius);
  return {
    panel: normalizeRect(frame, { x, y, w, h }),
    point: { x: px / frame.width, y: py / frame.height },
    box: normalizeRect(frame, {
      x: x0,
      y: y0,
      w: Math.max(px + radius, x + w) - x0,
      h: Math.max(py + radius, y + h) - y0,
    }),
  };
}

function quoteCardLayout(
  frame: CanvasFrame,
  placement: string,
  props: Readonly<Record<string, unknown>>,
  card: (w: number, h: number) => OverlayLayout,
): OverlayLayout {
  const em = (key: string) => textEm(String(props[key] ?? ''));
  const wide = placement === 'lower_third' && !frame.portrait;
  const lines = clamp(Math.ceil(em('quote') / (wide ? 24 : 15)), 1, 3);
  const textWidth = Math.ceil(em('quote') / lines) * 42 + 184;
  const bylineWidth = 218 + Math.max(em('author') * 30, em('source') * 23);
  const w = clamp(Math.max(textWidth, bylineWidth), 540, wide ? 1160 : 736);
  return { ...card(w, 134 + lines * 56 + (props.source ? 36 : 0)), quoteLines: lines };
}

function priceTagLayout(
  props: Readonly<Record<string, unknown>>,
  card: (w: number, h: number) => OverlayLayout,
): OverlayLayout {
  const em = (key: string) => textEm(String(props[key] ?? ''));
  const width = Math.max((em('price') + em('currency')) * 92 + 68, em('promo') * 29 + 60);
  return card(
    clamp(width, 346, 580),
    140 + (props.promo ? 52 : 0) + (props.originalPrice !== undefined ? 46 : 0),
  );
}

function computeAspectOverlayLayout(
  id: NewsProductOverlayId,
  props: Readonly<Record<string, unknown>>,
  aspectRatio: AspectRatio,
): OverlayLayout {
  const frame = buildCanvasFrame(aspectRatio);
  const placement = String(props.placement ?? '');
  const em = (key: string) => textEm(String(props[key] ?? ''));
  const card = (w: number, h: number) => placeCard(frame, id, placement, { w, h });
  switch (id) {
    case 'overlay_news_bug': {
      const clock = props.timeLabel ? 44 + 26 * em('timeLabel') : 0;
      return card(52 + Math.max(34, 34 * em('title')) + (props.live ? 112 : 0) + clock, 74);
    }
    case 'overlay_news_ticker':
      return card(frame.right - frame.left, 84);
    case 'overlay_quote_card':
      return quoteCardLayout(frame, placement, props, card);
    case 'overlay_spec_card':
      return card(564, 112 + (Array.isArray(props.rows) ? props.rows.length : 0) * 78);
    case 'overlay_price_tag':
      return priceTagLayout(props, card);
    case 'overlay_part_callout':
      return partCalloutLayout(frame, props);
  }
}

/** 输入通过模板契约校验的参数（含 placement），供宿主选位和物化源码共用。 */
export function newsProductOverlayLayout(
  id: NewsProductOverlayId,
  props: Readonly<Record<string, unknown>>,
): Record<AspectRatio, OverlayLayout> {
  return {
    '16:9': computeAspectOverlayLayout(id, props, '16:9'),
    '9:16': computeAspectOverlayLayout(id, props, '9:16'),
  };
}
