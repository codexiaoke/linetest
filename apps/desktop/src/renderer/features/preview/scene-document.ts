import type { CanvasSelectionContext, NormalizedRect } from '@linetest/contracts';
import type { FrameViewport } from '@linetest/scene-runtime';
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
/** 截图只传 PNG 的 Base64 内容。缺少 Canvas 或浏览器限制 SVG 光栅化时保留结构化选区。 */
export async function frameImage(
  svg: string,
  view: FrameViewport,
): Promise<CanvasSelectionContext['image']> {
  if (!svg || typeof document === 'undefined' || typeof Image === 'undefined') return;
  try {
    // 只有用户主动附加选区时才生成位图，独立 SVG 图像无法继承预览文档的字体。
    if (usesFilmFont(svg) && window.linetest?.renderFilmPreview) {
      const png = await window.linetest.renderFilmPreview({ svg, aspectRatio: view.aspectRatio });
      return { mimeType: 'image/png', data: png.slice(22) };
    }
    const canvas = document.createElement('canvas');
    canvas.width = view.widthPx;
    canvas.height = view.heightPx;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    await img.decode();
    ctx.drawImage(img, 0, 0);
    const data = canvas.toDataURL('image/png').split(',')[1];
    return data ? { mimeType: 'image/png', data } : undefined;
  } catch {
    return undefined;
  }
}
