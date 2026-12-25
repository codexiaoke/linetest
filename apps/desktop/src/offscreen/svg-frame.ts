// 仅成片离屏窗口开启 CanvasDrawElement。该接口尚未进入 TypeScript 的 DOM 声明。
interface PaintCanvas extends HTMLCanvasElement {
  layoutSubtree: boolean;
  requestPaint(): void;
  onpaint: (() => void) | null;
}

interface ElementDrawing extends CanvasRenderingContext2D {
  drawElementImage(element: HTMLElement, x: number, y: number): void;
}

function waitForLayout(canvas: PaintCanvas) {
  return new Promise<void>((resolve, reject) => {
    // 不允许缺失的绘制回调阻塞导出队列，或把上一次的画面当成本帧。
    const timer = setTimeout(() => {
      canvas.onpaint = null;
      reject(new Error('4K 画面排版超时'));
    }, 5000);
    canvas.onpaint = () => {
      clearTimeout(timer);
      canvas.onpaint = null;
      resolve();
    };
    canvas.requestPaint();
  });
}

/**
 * 4K 叠化时，多个放大的 SVG 合成层会耗尽 Chromium 分块预算。即使收到 paint，
 * 仍可能只有背景。让浏览器先为整棵矢量子树生成绘制记录，提交时只更新一张原尺寸画布。
 * 仍由当前文档排版，保留已加载的成片字体、裁剪和渐变引用。
 */
export async function prepareSvgCommit(scene: HTMLElement, html: string) {
  if (
    innerWidth * innerHeight < 3840 * 2160 ||
    !html.startsWith('<svg') ||
    /<foreignObject/i.test(html)
  )
    return;
  const current = scene.firstElementChild;
  const canvas = (
    current instanceof HTMLCanvasElement && current.hasAttribute('layoutsubtree')
      ? current
      : document.createElement('canvas')
  ) as PaintCanvas;
  const content = canvas.firstElementChild ?? document.createElement('div');
  if (!(content instanceof HTMLElement)) throw new Error('4K 画面容器类型不正确');
  if (!canvas.isConnected) {
    canvas.width = innerWidth;
    canvas.height = innerHeight;
    canvas.layoutSubtree = true;
    canvas.style.cssText = 'display:block;position:absolute;inset:0;z-index:-1';
    content.style.cssText = 'width:100%;height:100%';
    canvas.append(content);
    document.body.append(canvas);
  }
  try {
    const context = canvas.getContext('2d') as ElementDrawing | null;
    if (!context?.drawElementImage) throw new Error('离屏窗口不支持 4K 矢量画面合成');
    content.innerHTML = html;
    await waitForLayout(canvas);
    return () => {
      context.globalCompositeOperation = 'copy';
      context.drawElementImage(content, 0, 0);
      if (canvas !== current) {
        canvas.style.cssText = 'display:block';
        scene.replaceChildren(canvas);
      }
    };
  } catch (error) {
    if (canvas !== current) canvas.remove();
    throw error;
  }
}
