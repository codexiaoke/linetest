import type { CanvasSelectionContext, NormalizedRect } from '@linetest/contracts';
import { usesFilmFont } from '../../shared/media/film-fonts';

/** 与离屏文档一致，锁定浏览器控件和滚动条的配色，作品颜色仍由画面运行时决定。 */
export function sceneDocument(svg: string) {
  return (
    '<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="only light">' +
    '<style>html{color-scheme:only light}html,body{margin:0;overflow:hidden}</style></head><body>' +
    svg +
    '</body></html>'
  );
}
export function normalizedPoint(
  x: number,
  y: number,
  b: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
) {
  return {
    x: Math.min(1, Math.max(0, (x - b.left) / b.width)),
    y: Math.min(1, Math.max(0, (y - b.top) / b.height)),
  };
}
export function regionBetween(
  a: { x: number; y: number },
  b: { x: number; y: number },
): NormalizedRect | undefined {
  const x = Math.min(a.x, b.x),
    y = Math.min(a.y, b.y);
  const width = Math.min(1 - x, Math.abs(b.x - a.x)),
    height = Math.min(1 - y, Math.abs(b.y - a.y));
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}
/** 框选只附局部 PNG，坐标仍相对整帧。无法截图时只保留结构化选区，不能回退到整帧图片。 */
export async function frameImage(
  svg: string,
  { aspectRatio, region }: Pick<CanvasSelectionContext, 'aspectRatio' | 'region'>,
): Promise<CanvasSelectionContext['image']> {
  if (!svg || typeof document === 'undefined' || typeof Image === 'undefined') return;
  try {
    // 只有用户主动附加选区时才生成位图，独立 SVG 图像无法继承预览文档的字体。
    const png =
      usesFilmFont(svg) && window.linetest?.renderFilmPreview
        ? await window.linetest.renderFilmPreview({ svg, aspectRatio })
        : undefined;
    if (png && !region) return { mimeType: 'image/png', data: png.slice(22) };
    const img = new Image();
    img.src = png ?? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    await img.decode();
    // 按原图像素向外取整，预览缩放和屏幕像素比不参与裁切。
    const { naturalWidth: width, naturalHeight: height } = img;
    const box = region ?? { x: 0, y: 0, width: 1, height: 1 };
    const left = Math.floor(box.x * width);
    const top = Math.floor(box.y * height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil((box.x + box.width) * width) - left;
    canvas.height = Math.ceil((box.y + box.height) * height) - top;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(img, -left, -top);
    const data = canvas.toDataURL('image/png').split(',')[1];
    return data ? { mimeType: 'image/png', data } : undefined;
  } catch {
    return undefined;
  }
}
