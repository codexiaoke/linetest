import type { FrameIndex, WorkVisualTheme } from '@linetest/contracts';
import type { SceneObject } from '../core/frame-types.js';

/** 扩展渲染器的像素尺寸、片段局部帧号与归一化进度。 */
export interface ScenePackWidgetContext {
  readonly width: number;
  readonly height: number;
  readonly frame: FrameIndex;
  readonly progress: number;
  readonly theme: Readonly<WorkVisualTheme>;
}

/** 受信任的扩展代码应返回确定性的 SVG 片段，并自行转义用户参数。 */
export type ScenePackWidgetRenderer = (
  widget: Extract<SceneObject, { kind: 'pack_widget' }>,
  context: ScenePackWidgetContext,
) => string;

/** 原语包用稳定 ID 登记组件渲染器，不参与作品存储或媒体解码。 */
export interface ScenePackDefinition {
  readonly packId: string;
  readonly widgets: Readonly<Record<string, ScenePackWidgetRenderer>>;
}
