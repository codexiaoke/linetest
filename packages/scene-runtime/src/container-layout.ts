import type { AspectRatio, ContainerTemplateId, NormalizedRect } from '@linetest/contracts';

/** 每个画幅按素材槽顺序保存归一化屏幕区域，供宿主定位和模板物化共用。 */
export type ContainerLayout = Record<AspectRatio, readonly NormalizedRect[]>;

/** 设备按屏幕物理宽高比居中，竖版单独安排高度，给底部字幕和平台控件留空。 */
export function containerLayout(
  id: ContainerTemplateId,
  props: Readonly<Record<string, unknown>>,
): ContainerLayout {
  function slots(portrait: boolean): NormalizedRect[] {
    const width = portrait ? 1080 : 1920;
    const height = portrait ? 1920 : 1080;
    const rect = (x: number, y: number, w: number, h: number) => ({
      x: x / width,
      y: y / height,
      width: w / width,
      height: h / height,
    });
    switch (id) {
      case 'overlay_phone_mockup':
        return [portrait ? rect(180, 160, 720, 1280) : rect(717, 108, 486, 864)];
      case 'overlay_laptop_mockup':
        return [portrait ? rect(140, 675, 800, 450) : rect(256, 114, 1408, 792)];
      case 'overlay_split_screen': {
        const x = portrait ? 72 : 108;
        const y = portrait ? 144 : 72;
        const w = portrait ? 864 : 1704;
        const h = portrait ? 1368 : 936;
        const gap = props.divider === false ? 0 : 24;
        if (props.direction === 'vertical') {
          const half = (h - gap) / 2;
          return [rect(x, y, w, half), rect(x, y + half + gap, w, half)];
        }
        const half = (w - gap) / 2;
        return [rect(x, y, half, h), rect(x + half + gap, y, half, h)];
      }
      case 'overlay_picture_in_picture': {
        const w = portrait ? 432 : 576;
        const h = portrait ? 432 : 324;
        const placement = String(props.placement ?? 'top_right');
        const x = placement.endsWith('left')
          ? width * 0.075
          : width * (portrait ? 0.855 : 0.925) - w;
        const y = placement.startsWith('top')
          ? height * 0.075
          : height * (portrait ? 0.78 : 0.925) - h;
        return [rect(0, 0, width, height), rect(Math.round(x), Math.round(y), w, h)];
      }
    }
  }
  return { '16:9': slots(false), '9:16': slots(true) };
}
