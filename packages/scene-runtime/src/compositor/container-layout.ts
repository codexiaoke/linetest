import type { AspectRatio, ContainerTemplateId, NormalizedRect } from '@linetest/contracts';

/** 每个画幅按素材槽顺序保存归一化屏幕区域，供宿主定位和模板物化共用。 */
export type ContainerLayout = Record<AspectRatio, readonly NormalizedRect[]>;

type RectFn = (x: number, y: number, w: number, h: number) => NormalizedRect;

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
  if (props.direction === 'vertical' || (props.direction === undefined && portrait)) {
    const half = (h - gap) / 2;
    return [rect(x, y, w, half), rect(x, y + half + gap, w, half)];
  }
  const half = (w - gap) / 2;
  return [rect(x, y, half, h), rect(x + half + gap, y, half, h)];
}

function pipContainerSlots(
  width: number,
  height: number,
  props: Readonly<Record<string, unknown>>,
  rect: RectFn,
): NormalizedRect[] {
  // 小窗随画幅旋转，两条邻边使用同一短边基准，避免百分比边距在长边放大。
  const w = width * 0.3;
  const h = height * 0.3;
  const margin = 132;
  const placement = String(props.placement ?? 'top_right');
  const x = placement.endsWith('left') ? margin : width - margin - w;
  const y = placement.startsWith('top') ? margin : height - margin - h;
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
        return pipContainerSlots(width, height, props, rect);
    }
  }
  return { '16:9': slots(false), '9:16': slots(true) };
}
