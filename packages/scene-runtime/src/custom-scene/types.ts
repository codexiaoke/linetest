import type { RationalFps, WorkVisualTheme } from '@linetest/contracts';
import type { MediaSource } from '../core/frame-types.js';
import type { Box } from '../core/geometry-types.js';
import type { InlineAssetUrlOptions } from '../core/inline-media.js';
import type { VectorIconName, VectorIconSvgOptions } from '../core/vector-icons.js';
import type { HtmlScenePointerContext } from '../html-replica/types.js';
import type {
  DeterministicRng,
  MotionToolkit,
  SceneAudioReactive,
} from '../motion/motion-toolkit.js';

export type { HtmlScenePointerContext } from '../html-replica/types.js';

/** 传入自定义画面纯函数的确定性帧上下文，不含挂钟时间、真随机数或宿主窗口句柄。 */
export interface CustomSceneContext {
  readonly frameIndex: number;
  /** 仅顺接转场的前镜可超出原时长。localFrame 和 timeSec 继续驱动动画，totalFrames 不变，progress 封顶为 1 以免插值越界。 */
  readonly localFrame: number;
  readonly totalFrames: number;
  readonly progress: number;
  readonly timeSec?: number;
  readonly width: number;
  readonly height: number;
  readonly fps: Readonly<RationalFps>;
  /** 内置字体 ID 到含中文回退的 CSS 字体栈。 */
  readonly fonts?: Readonly<Record<string, string>>;
  readonly theme: Readonly<WorkVisualTheme>;
  readonly props: Readonly<Record<string, unknown>>;
  /** 作品已探测视觉素材的宽高、帧率与时长只读映射。 */
  readonly mediaSources?: Readonly<Record<string, MediaSource>>;
  /** 生成可在 HTML `<img>`/`<video>`、SVG `<image>` 与 CSS `url()` 中内嵌作品素材的地址。 */
  readonly asset?: (assetId: string, options?: InlineAssetUrlOptions) => string;
  /** 未传入时由宿主统一注入冻结的动效库，含坐标运镜、弹入、压暗和错峰。 */
  readonly motion?: MotionToolkit;
  /** 只读音频响应代理，基于准备阶段固化的能量包络纯帧求值，无音轨时安全返回 0。 */
  readonly audio?: SceneAudioReactive;
  readonly rand?: DeterministicRng;
  /** 渲染内置 48 枚 24×24 线性矢量图标为 `<g>` SVG 片段。 */
  readonly icon?: (name: VectorIconName | (string & {}), options?: VectorIconSvgOptions) => string;
  /** 内置矢量图标名称只读列表。 */
  readonly icons?: readonly VectorIconName[];
}

/** 经词法沙箱编译后的自定义画面模块接口，统一承载 SVG、HTML 和画布运行时。 */
export interface CompiledCustomSceneModule {
  readonly setup?: (env: unknown) => unknown;
  readonly renderFrame: (ctx: unknown, state?: unknown) => unknown;
  /** HTML 画面可选导出整段光标轨迹，宿主校验后用于绘制和排点击音效。 */
  readonly pointerPath?: (ctx: HtmlScenePointerContext) => unknown;
  /** 可选纯函数：上报当前帧真实前景内容的局部包围盒，供 `inspectFrameLayout` 做精准安全区与字幕重叠检查。 */
  readonly measureElements?: (ctx: CustomSceneContext) => unknown;
  readonly dispose?: (state: unknown) => void;
}

/** 自定义画面可选返回的子元素包围盒，用于排版质检与预览命中区。 */
export interface CustomSceneElementBox {
  readonly id: string;
  readonly box: Box;
  /** 为 true 时声明该区域是不透明遮蔽底板（如全画幅原理模板背景），完全覆盖下层元素时免报下层告警。 */
  readonly opaqueBackdrop?: boolean;
}

/** 自定义画面纯函数求值结果：安全静态 SVG 片段，可选附带子元素区域。 */
export interface CustomSceneResult {
  readonly svg: string;
  readonly elements?: readonly CustomSceneElementBox[];
}

/** 宿主按作品相对路径提供的已转译自定义画面源码映射。 */
export type CustomSceneSources = Readonly<Record<string, string>>;
