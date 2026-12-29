import type { BrowserWindow, NativeImage } from 'electron';
import type { FrameInspectionInput } from '../../../infra/ports.js';

// Windows 会在建窗时限制到桌面工作区，DIP 往返取整还会改变内容边缘。
// 多留一圈合成空间，实际排版只使用左上角的目标像素，绝不缩放或补齐缺失的像素。
const MARGIN = 4;

/** 只在隐藏的 Windows 成片窗口模拟 1:1 视口，不能改变工作台或系统的缩放。 */
export function pinPixelViewport(window: BrowserWindow, width: number, height: number) {
  if (process.platform !== 'win32') return;
  window.setContentSize(width + MARGIN, height + MARGIN);
  window.webContents.enableDeviceEmulation({
    screenPosition: 'desktop',
    screenSize: { width, height },
    viewPosition: { x: 0, y: 0 },
    viewSize: { width, height },
    deviceScaleFactor: 1,
    scale: 1,
  });
}

/** Windows 换表面时 Viz 可能暂时没有可读的帧。只对该错误等下一次合成重读一次，不重新求值场景。 */
export async function captureSurface(window: BrowserWindow) {
  const capture = () => window.webContents.capturePage(undefined, { stayHidden: true });
  try {
    return await capture();
  } catch (error) {
    if (
      process.platform !== 'win32' ||
      !(error instanceof Error) ||
      error.message !== 'UnknownVizError' ||
      window.isDestroyed()
    )
      throw error;
    await window.webContents.executeJavaScript(
      'new Promise(resolve => requestAnimationFrame(() => resolve()))',
    );
    return capture();
  }
}

/** 初次调整窗口产生的白底 paint 可能晚于首帧提交。只在首帧提交后等待合成并读取最新表面。 */
export async function readViewportImage(
  window: BrowserWindow,
  painted: NativeImage | undefined,
  initial: boolean,
) {
  if (process.platform !== 'win32' || !initial) {
    // 合成器可以跳过逐像素相同的文档，超时后回退读取当前表面。
    return painted && !painted.isEmpty() ? painted : captureSurface(window);
  }
  await window.webContents.executeJavaScript(
    'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))',
  );
  return captureSurface(window);
}

/** PNG、原始位图与缓存共享同一裁切结果。小于目标或超出取整余量的抓帧必须拒绝。 */
export function capturedViewport(image: NativeImage, width: number, height: number): NativeImage {
  const size = image.getSize();
  if (image.isEmpty()) throw new Error('离屏截图为空或像素尺寸错误');
  if (size.width === width && size.height === height) return image;
  const fits = (delta: number) => delta >= 0 && delta <= MARGIN * 2;
  if (process.platform === 'win32' && fits(size.width - width) && fits(size.height - height)) {
    const cropped = image.crop({ x: 0, y: 0, width, height });
    const actual = cropped.getSize();
    if (!cropped.isEmpty() && actual.width === width && actual.height === height) return cropped;
  }
  throw new Error('离屏截图为空或像素尺寸错误');
}

/** 以实际合成画面为坐标系，向外对齐像素边界，亚像素选区至少保留一个像素。 */
export function cropInspection(
  image: NativeImage,
  region: NonNullable<FrameInspectionInput['region']>,
  onCrop?: (image: NativeImage) => void,
) {
  const [left, top, w, h] = region;
  const { width, height } = image.getSize();
  const x = Math.min(width - 1, Math.floor(left * width));
  const y = Math.min(height - 1, Math.floor(top * height));
  const crop = image.crop({
    x,
    y,
    width: Math.max(1, Math.ceil((left + w) * width) - x),
    height: Math.max(1, Math.ceil((top + h) * height) - y),
  });
  // 纹理采样与审片员拿到的图必须来自同一份裁切，不重新渲染。
  onCrop?.(crop);
  return crop.toPNG({ scaleFactor: 1 });
}
