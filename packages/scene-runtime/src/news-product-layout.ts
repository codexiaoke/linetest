import type { AspectRatio, NewsProductOverlayId, NormalizedRect } from '@linetest/contracts';
import { safeArea, textEm } from './geometry.js';
import { clamp } from './math-sampling.js';
import { computeSubtitleOccupiedBounds } from './subtitles.js';

/** box 是含引线和脉冲的最大占用框，panel 是文字底板。坐标都相对整幅画面归一化。 */
interface OverlayLayout {
  box: NormalizedRect;
  panel: NormalizedRect;
  quoteLines?: number;
  point?: { x: number; y: number };
}

/** 输入通过模板契约校验的参数（含 placement），供宿主选位和物化源码共用。 */
export function newsProductOverlayLayout(
  id: NewsProductOverlayId,
  props: Readonly<Record<string, unknown>>,
): Record<AspectRatio, OverlayLayout> {
  function layout(aspectRatio: AspectRatio): OverlayLayout {
    const portrait = aspectRatio === '9:16';
    const width = portrait ? 1080 : 1920;
    const height = portrait ? 1920 : 1080;
    const view = { widthPx: width, heightPx: height, aspectRatio };
    const safe = safeArea(view);
    const left = safe.x + 12;
    const right = safe.x + safe.width - 12;
    const top = safe.y + 20;
    const bottom =
      Math.min(height * (portrait ? 0.8 : 0.82), computeSubtitleOccupiedBounds(view).topPx) - 24;
    const placement = String(props.placement ?? '');
    const rect = (x: number, y: number, w: number, h: number) => ({
      x: x / width,
      y: y / height,
      width: w / width,
      height: h / height,
    });
    function card(w: number, h: number): OverlayLayout {
      let x = left;
      let y = height * 0.44 - h / 2;
      if (placement.endsWith('right')) x = right - w;
      if (placement.startsWith('top_')) y = top;
      if (placement === 'center' || placement === 'lower_third') x = (left + right - w) / 2;
      if (placement === 'center') y = (height - h) / 2;
      if (
        placement === 'bottom_right' ||
        placement === 'lower_third' ||
        id === 'overlay_news_ticker'
      )
        y = bottom - h;
      const box = rect(x, y, w, h);
      return { box, panel: box };
    }
    const em = (key: string) => textEm(String(props[key] ?? ''));
    switch (id) {
      case 'overlay_news_bug': {
        const clock = props.timeLabel ? 44 + 26 * em('timeLabel') : 0;
        return card(52 + Math.max(34, 34 * em('title')) + (props.live ? 112 : 0) + clock, 74);
      }
      case 'overlay_news_ticker':
        return card(right - left, 84);
      case 'overlay_quote_card': {
        const wide = placement === 'lower_third' && !portrait;
        const lines = clamp(Math.ceil(em('quote') / (wide ? 24 : 15)), 1, 3);
        const textWidth = Math.ceil(em('quote') / lines) * 42 + 184;
        const bylineWidth = 218 + Math.max(em('author') * 30, em('source') * 23);
        const w = clamp(Math.max(textWidth, bylineWidth), 540, wide ? 1160 : 736);
        return { ...card(w, 134 + lines * 56 + (props.source ? 36 : 0)), quoteLines: lines };
      }
      case 'overlay_spec_card':
        return card(564, 112 + (Array.isArray(props.rows) ? props.rows.length : 0) * 78);
      case 'overlay_price_tag': {
        const width = Math.max((em('price') + em('currency')) * 92 + 68, em('promo') * 29 + 60);
        return card(
          clamp(width, 346, 580),
          140 + (props.promo ? 52 : 0) + (props.originalPrice !== undefined ? 46 : 0),
        );
      }
      case 'overlay_part_callout': {
        // 只有锚点落入平台或字幕保留区时才向内收，保留脉冲的最大半径。
        const radius = 24;
        const px = clamp(Number(props.x) * width, left + radius, right - radius);
        const py = clamp(Number(props.y) * height, top + radius, bottom - radius);
        const toRight = px <= (left + right) / 2;
        const space = toRight ? right - px : px - left;
        const w = Math.min(
          space - 76,
          Math.max(232, 34 * em('title') + 60, 24 * em('detail') + 60),
        );
        const h = props.detail ? 126 : 82;
        const distance = Math.min(space - w, portrait ? 166 : 242);
        const x = toRight ? px + distance : px - distance - w;
        const y = py + (py > (top + bottom) / 2 ? -h - 54 : 54);
        const x0 = Math.min(x, px - radius);
        const y0 = Math.min(y, py - radius);
        return {
          panel: rect(x, y, w, h),
          point: { x: px / width, y: py / height },
          box: rect(x0, y0, Math.max(px + radius, x + w) - x0, Math.max(py + radius, y + h) - y0),
        };
      }
    }
  }
  return { '16:9': layout('16:9'), '9:16': layout('9:16') };
}
