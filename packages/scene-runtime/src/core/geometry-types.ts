import type { AspectRatio } from '@linetest/contracts';

/** 成片视口以实际输出像素指定，横竖版独立求值。 */
export interface FrameViewport {
  /** 包装层导出仅绘制指定片段并省去根底板；仍按全片准备锚点和字幕避让。 */
  readonly overlayClipIds?: ReadonlySet<string>;
  /** 截图对照专用视口只跳过宿主镜头，不影响作品、页面滚动与作者布局。 */
  readonly ignoreHtmlCamera?: boolean;
  readonly aspectRatio: AspectRatio;
  readonly widthPx: number;
  readonly heightPx: number;
}

/** 二维像素或归一化坐标点。 */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** 坐标和宽高使用所在画布的像素单位。 */
export interface Box extends Point {
  readonly width: number;
  readonly height: number;
}
