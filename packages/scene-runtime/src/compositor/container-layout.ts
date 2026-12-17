import type { AspectRatio, ContainerTemplateId, NormalizedRect } from '@linetest/contracts';
import { computeSubtitleOccupiedBounds } from '../subtitles/bounds.js';

/** 每个画幅按素材槽顺序保存归一化屏幕区域，供宿主定位和模板物化共用。 */
export type ContainerLayout = Record<AspectRatio, readonly NormalizedRect[]>;

type RectFn = (x: number, y: number, w: number, h: number) => NormalizedRect;

function clampRatio(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0.5;
  return Math.max(0.3, Math.min(0.7, raw));
}

function splitScreenSlots(
  portrait: boolean,
  width: number,
  props: Readonly<Record<string, unknown>>,
  rect: RectFn,
): NormalizedRect[] {
  const x = portrait ? 132 : 108;
  const y = portrait ? 144 : 72;
  const w = width - 2 * x;
  const h = portrait ? 1368 : 936;
  const gap = props.divider === false ? 0 : 24;
  const ratio = clampRatio(props.splitRatio);
  if (props.direction === 'vertical' || (props.direction === undefined && portrait)) {
    const firstH = (h - gap) * ratio;
    return [rect(x, y, w, firstH), rect(x, y + firstH + gap, w, h - gap - firstH)];
  }
  const firstW = (w - gap) * ratio;
  return [rect(x, y, firstW, h), rect(x + firstW + gap, y, w - gap - firstW, h)];
}

function pipDimensions(
  portrait: boolean,
  width: number,
  height: number,
  shape: string,
): { readonly w: number; readonly h: number } {
  if (shape === 'circle') {
    const side = portrait ? 288 : 280;
    return { w: side, h: side };
  }
  if (shape === 'portrait_card') {
    return portrait ? { w: 240, h: 426 } : { w: 220, h: 390 };
  }
  return { w: width * 0.3, h: height * 0.3 };
}

function pipContainerSlots(
  frame: { readonly portrait: boolean; readonly width: number; readonly height: number },
  props: Readonly<Record<string, unknown>>,
  rect: RectFn,
): NormalizedRect[] {
  const { portrait, width, height } = frame;
  const shape = String(props.shape ?? 'rounded');
  const { w, h } = pipDimensions(portrait, width, height, shape);
  const margin = 132;
  const placement = String(props.placement ?? 'top_right');
  const x = placement.endsWith('left') ? margin : width - margin - w;
  const subtitleTop = computeSubtitleOccupiedBounds({
    aspectRatio: portrait ? '9:16' : '16:9',
    widthPx: width,
    heightPx: height,
  }).topPx;
  const bottomEdge = Math.min(height - margin, Math.floor(subtitleTop) - 24);
  const y = placement.startsWith('top') ? margin : Math.max(margin, bottomEdge - h);
  return [rect(0, 0, width, height), rect(x, y, w, h)];
}

/** 设备按屏幕物理宽高比居中，竖版单独安排高度，给底部字幕留空，平台控件遮挡由排版检查按真实洞口提示。 */
export function containerLayout(
  id: ContainerTemplateId,
  props: Readonly<Record<string, unknown>>,
): ContainerLayout {
  function slots(portrait: boolean): NormalizedRect[] {
    const width = portrait ? 1080 : 1920;
    const height = portrait ? 1920 : 1080;
    const rect: RectFn = (x, y, w, h) => ({
      x: x / width,
      y: y / height,
      width: w / width,
      height: h / height,
    });
    switch (id) {
      case 'overlay_phone_mockup':
        return [portrait ? rect(180, 160, 720, 1280) : rect(717, 108, 486, 864)];
      case 'overlay_laptop_mockup':
        return [portrait ? rect(68, 630, 944, 531) : rect(256, 114, 1408, 792)];
      case 'overlay_split_screen':
        return splitScreenSlots(portrait, width, props, rect);
      case 'overlay_picture_in_picture':
        return pipContainerSlots({ portrait, width, height }, props, rect);
    }
  }
  return { '16:9': slots(false), '9:16': slots(true) };
}
