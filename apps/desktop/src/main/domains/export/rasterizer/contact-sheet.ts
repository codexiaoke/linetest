import type { WorkDocument } from '@linetest/contracts';
import type { FrameViewport } from '@linetest/scene-runtime';

export const SINGLE_INSPECT_MAX_EDGE = 960;
export const CONTACT_SHEET_MAX_EDGE = 1280;

function resizeNativeImage(image: Electron.NativeImage, maxEdge: number): Electron.NativeImage {
  const { width, height } = image.getSize();
  if (Math.max(width, height) <= maxEdge) return image;
  return width >= height
    ? image.resize({ width: maxEdge, quality: 'good' })
    : image.resize({ height: maxEdge, quality: 'good' });
}

async function encodeWithNativeImage(
  buffer: Buffer,
  maxEdge: number,
): Promise<{ mimeType: 'image/jpeg'; data: string } | undefined> {
  const electron = await import('electron');
  const nativeImage = electron.nativeImage;
  if (!nativeImage || typeof nativeImage.createFromBuffer !== 'function') return undefined;
  const image = nativeImage.createFromBuffer(buffer);
  if (image.isEmpty()) return undefined;
  const jpeg = resizeNativeImage(image, maxEdge).toJPEG(84);
  return jpeg.length > 0 ? { mimeType: 'image/jpeg', data: jpeg.toString('base64') } : undefined;
}

/** 缩放并压缩离屏抽检图或生成图缩略图以控制视觉模型上下文体积；非 Electron 单测环境保留原始位图。 */
export async function encodeInspectionImage(
  imageBytes: Uint8Array | Buffer,
  maxEdge: number,
  fallbackMime: 'image/png' | 'image/jpeg' = 'image/png',
): Promise<{ mimeType: 'image/png' | 'image/jpeg'; data: string }> {
  const buffer = Buffer.isBuffer(imageBytes)
    ? imageBytes
    : Buffer.from(imageBytes.buffer, imageBytes.byteOffset, imageBytes.byteLength);
  try {
    const encoded = await encodeWithNativeImage(buffer, maxEdge);
    if (encoded) return encoded;
  } catch {
    // 非 Electron 测试环境直接返回原始位图。
  }
  return { mimeType: fallbackMime, data: buffer.toString('base64') };
}

function escapeXmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function formatTileTime(frameIndex: number, fps: WorkDocument['fps']): string {
  // 先按绝对帧号舍入再分解分钟，密集动作仍用帧号区分相邻画面。
  const hundredths = Math.round((frameIndex * fps.denominator * 100) / fps.numerator);
  const mins = Math.floor(hundredths / 6000);
  const rem = (hundredths % 6000) / 100;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(2).padStart(5, '0')} · #${frameIndex}`;
}

/** 将多帧截图拼成单张带独立顶部时间码栏的 SVG 网格图，画面区完全位于时间码栏下方避免遮挡任何帧像素。 */
export function buildContactSheetHtml(
  items: readonly { frameIndex: number; dataUrl: string; label?: string }[],
  viewport: FrameViewport,
): string {
  const { widthPx, heightPx } = viewport;
  const count = items.length;
  const cols = count <= 2 ? count : count <= 4 ? 2 : count <= 9 ? 3 : 4;
  const rows = Math.ceil(count / cols);
  const pad = 16;
  const gap = 12;
  const cellW = Math.floor((widthPx - pad * 2 - gap * (cols - 1)) / cols);
  const cellH = Math.floor((heightPx - pad * 2 - gap * (rows - 1)) / rows);
  const headerH = Math.max(28, Math.min(40, Math.round(cellH * 0.1)));
  const badgeFont = Math.max(14, Math.min(21, Math.round(headerH * 0.54)));
  const imageY = headerH + 2;
  const imageH = Math.max(1, cellH - headerH - 4);
  const tiles = items
    .map((item, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = pad + col * (cellW + gap);
      const y = pad + row * (cellH + gap);
      const label = escapeXmlText(item.label ?? `#${item.frameIndex}`);
      const headerMidY = Math.round(headerH / 2) + 1;
      return (
        `<g transform="translate(${x} ${y})">` +
        `<rect x="0" y="0" width="${cellW}" height="${cellH}" rx="10" fill="#111622" stroke="#2a3447" stroke-width="2"/>` +
        `<rect x="2" y="2" width="${cellW - 4}" height="${headerH - 2}" rx="8" fill="#0d1320"/>` +
        `<line x1="2" y1="${headerH}" x2="${cellW - 2}" y2="${headerH}" stroke="#263144" stroke-width="1"/>` +
        `<circle cx="14" cy="${headerMidY}" r="4" fill="#38bdf8"/>` +
        `<text x="26" y="${headerMidY}" dominant-baseline="central" text-anchor="start" fill="#f8fafc" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="${badgeFont}" font-weight="700">${label}</text>` +
        `<image href="${item.dataUrl}" x="2" y="${imageY}" width="${cellW - 4}" height="${imageH}" preserveAspectRatio="xMidYMid meet"/>` +
        `</g>`
      );
    })
    .join('');
  return `<!doctype html><html><body style="margin:0;background:#090d16;overflow:hidden"><svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" viewBox="0 0 ${widthPx} ${heightPx}"><rect width="${widthPx}" height="${heightPx}" fill="#090d16"/>${tiles}</svg></body></html>`;
}

/** 上排两幅共用整帧坐标。下排先按相同坐标合成，再裁出窗口等比放大，避免两次缩放造成假错位。 */
export function buildComparisonHtml(
  frame: Buffer,
  screenshot: string,
  { widthPx: width, heightPx: height }: FrameViewport,
  region?: readonly [number, number, number, number],
) {
  const [x, y, w, h] = region ?? [0, 0, 1, 1];
  const left = x * width;
  const top = y * height;
  const windowWidth = w * width;
  const windowHeight = h * height;
  const size = `width="${width}" height="${height}"`;
  const crop = `${left} ${top} ${windowWidth} ${windowHeight}`;
  const fit = region ? 'none' : 'xMidYMid meet';
  return `<!doctype html><html><body style="margin:0;overflow:hidden;background:#202124">
    <svg xmlns="http://www.w3.org/2000/svg" ${size} viewBox="0 0 ${2 * width} ${2 * height}">
      <rect width="100%" height="100%" fill="#202124"/>
      <defs>
        <image id="frame" ${size} href="data:image/png;base64,${frame.toString('base64')}"/>
        <g id="reference">
          <rect ${size} fill="#101114"/>
          <image x="${left}" y="${top}" width="${windowWidth}" height="${windowHeight}" preserveAspectRatio="${fit}" href="data:image/jpeg;base64,${screenshot}"/>
        </g>
      </defs>
      <use href="#frame"/><use href="#reference" x="${width}"/>
      <svg x="0" y="${height}" width="${2 * width}" height="${height}" viewBox="${crop}" preserveAspectRatio="xMidYMid meet">
        <clipPath id="crop"><rect x="${left}" y="${top}" width="${windowWidth}" height="${windowHeight}"/></clipPath>
        <g clip-path="url(#crop)"><use href="#frame"/><use href="#reference" opacity="0.5"/></g>
      </svg>
    </svg></body></html>`;
}
