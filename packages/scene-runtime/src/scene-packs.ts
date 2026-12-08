import type { FrameIndex, WorkVisualTheme } from '@linetest/contracts';
import type { SceneObject } from './frame-types.js';
import { cosmicScifiPack } from './cosmic-scifi.js';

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

/** 注册产生新值，预览和导出可显式共享同一份包配置。 */
export class ScenePackRegistry {
  readonly #packs = new Map<string, ScenePackDefinition['widgets']>();

  constructor(packs: readonly ScenePackDefinition[] = []) {
    for (const { packId, widgets } of packs) {
      if (this.#packs.has(packId)) throw new Error(`原语包已注册：${packId}`);
      this.#packs.set(packId, Object.freeze({ ...widgets }));
    }
  }

  /** 返回带新包的注册表，原注册表仍可继续用于其他画面。 */
  register(pack: ScenePackDefinition): ScenePackRegistry {
    return new ScenePackRegistry([
      ...Array.from(this.#packs, ([packId, widgets]) => ({ packId, widgets })),
      pack,
    ]);
  }

  /** 只解析显式注册的组件，包或组件未安装时提示准确标识。 */
  resolve(packId: string, widgetId: string): ScenePackWidgetRenderer {
    const widgets = this.#packs.get(packId);
    const render = widgets && Object.hasOwn(widgets, widgetId) ? widgets[widgetId] : undefined;
    if (!render) throw new Error(`未找到原语包组件：${packId}/${widgetId}`);
    return render;
  }
}

/** 内置原语包随运行时提供，调用方可在此基础上登记自己的包。 */
export const DEFAULT_SCENE_PACK_REGISTRY = new ScenePackRegistry([cosmicScifiPack]);
