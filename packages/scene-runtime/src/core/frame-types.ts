import type {
  AspectRatio,
  HtmlLayout,
  AssetRecord,
  ClipPayload,
  ColorGradePresetId,
  FrameIndex,
  EffectSpec,
  NormalizedRect,
  PrimitiveObject,
  ResolvedPrimitiveObject,
  RationalFps,
  SemanticAction,
  TrackKind,
  Transform,
  TransitionSpec,
  LayoutIssueSchema,
  WorkbenchSnapshot,
  WorkVisualTheme,
} from '@linetest/contracts';
import type { SubtitlePage } from '../subtitles/types.js';
import type { HtmlLayoutProbe } from '../html-replica/types.js';
import type { PreparedAudioEnvelope } from '../motion/audio-reactive.js';
import type { Box, FrameViewport, Point } from './geometry-types.js';
import type { InlineMediaRequest } from './inline-media.js';
export type { Box, FrameViewport, Point } from './geometry-types.js';
export type { PreparedAudioEnvelope } from '../motion/audio-reactive.js';

/** 使用工作台已经校验的作品投影；只读视图同时接受主进程的可变输入。 */
export type ProjectedWork = Extract<WorkbenchSnapshot['view'], { status: 'preview' }>['work'];
export type SceneTimeline = Extract<WorkbenchSnapshot['view'], { status: 'preview' }>['timeline'];
export type SceneClip = ProjectedWork['tracks'][number]['clips'][number];
/** 布局和抽帧只接触准备阶段已解析的字面量。 */
export type SceneObject = Readonly<ResolvedPrimitiveObject>;
export type SceneAction = Extract<
  SceneClip['takes'][number]['payload'],
  { kind: 'primitive_scene' }
>['actions'][number];
/** 媒体探测值由宿主提供，时长为源刻度；缺少探测数据时使用作品帧率和画幅。 */
export interface MediaSource {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly fps?: Readonly<RationalFps>;
  readonly durationTicks?: number;
}
export interface CodeToken {
  readonly key: string;
  readonly text: string;
  readonly row: number;
  readonly columnEm: number;
  readonly accent: boolean;
  /** 准备时由作品底色选定的 Shiki 语法色。 */
  readonly color?: string;
}
export interface CodeStep {
  readonly lineCount: number;
  readonly tokens: readonly CodeToken[];
  readonly pairs: readonly { readonly from: number; readonly to: number }[];
}
export interface GraphGeometry {
  readonly width: number;
  readonly height: number;
  readonly nodes: readonly (Box & { readonly id: string; readonly label: string })[];
  readonly edges: readonly {
    readonly id: string;
    readonly label: string;
    readonly from: string;
    readonly to: string;
    readonly labelCenter?: Point;
    readonly points: readonly Point[];
  }[];
}
export interface Formula {
  readonly html: string;
  readonly widthEm: number;
  readonly heightEm: number;
}
export type PreparedObject =
  | (Extract<SceneObject, { kind: 'code_stepper' }> & {
      readonly keyedSteps: readonly CodeStep[];
      readonly editorBackground: string;
      readonly maxLineCount: number;
      readonly maxLineEm: number;
    })
  | (Extract<SceneObject, { kind: 'diagram_graph' }> & { readonly graph: GraphGeometry })
  | (Extract<SceneObject, { kind: 'math_formula' }> & { readonly formula: Formula })
  | Exclude<SceneObject, { kind: 'code_stepper' | 'diagram_graph' | 'math_formula' }>;
export interface TimedAction {
  readonly action: SceneAction;
  readonly startTick: number;
}
export interface TimedEffect {
  readonly effect: SceneClip['effects'][number];
  readonly startTick: number;
  readonly endTick: number;
  readonly paths: readonly string[];
}
/** 准备阶段按横竖两种画幅预先固化的旁白分屏表，抽帧阶段仅按帧对应刻度纯查表。 */
export interface PreparedSubtitlePages {
  readonly '16:9': readonly SubtitlePage[];
  readonly '9:16': readonly SubtitlePage[];
}
type Payload = SceneClip['takes'][number]['payload'];
export type PreparedPayload =
  | Exclude<Payload, { kind: 'primitive_scene' | 'media' | 'narration' }>
  | (Extract<Payload, { kind: 'media' }> & { readonly assetKind: AssetRecord['kind'] })
  | (Extract<Payload, { kind: 'narration' }> & { readonly pages: PreparedSubtitlePages })
  | {
      readonly kind: 'primitive_scene';
      readonly objects: readonly PreparedObject[];
      readonly actions: readonly TimedAction[];
    };
export interface PreparedClip {
  readonly id: string;
  readonly trackId: string;
  readonly trackKind: TrackKind;
  readonly timing: SceneTimeline['clips'][number];
  readonly title: string;
  readonly cues: SceneClip['cues'];
  readonly transform?: SceneClip['transform'];
  readonly aspectOverrides: SceneClip['aspectOverrides'];
  readonly payload: PreparedPayload;
  readonly effects: readonly TimedEffect[];
}
/** 可写入 JSON 缓存的固化值；所有深层成员在准备返回前都会冻结。 */
export interface PreparedWorkScenes {
  /** 主机给当前帧补齐的离屏测量快照，null 表示测量失败，不能沿用上一帧。 */
  readonly htmlLayouts?: {
    readonly frameIndex: number;
    readonly byClip: Readonly<Record<string, HtmlLayout | null>>;
  };
  readonly version: 5;
  readonly cacheKey: string;
  readonly fps: Readonly<RationalFps>;
  readonly theme: Readonly<WorkVisualTheme>;
  readonly aspectRatio: AspectRatio;
  readonly clips: readonly PreparedClip[];
  readonly transitions: readonly Readonly<TransitionSpec>[];
  readonly mediaSources: Readonly<Record<string, MediaSource>>;
  /** 可选：准备阶段从作品音轨一次性固化的 60 Hz 能量包络，供自定义画面纯帧查询。 */
  readonly audioEnvelope?: PreparedAudioEnvelope;
}
/** 缓存必须来自此运行时先前产生的可信快照；输入内容或媒体探测值变化即失效。 */
export interface PrepareOptions {
  readonly cache?: PreparedWorkScenes;
  readonly mediaSources?: Readonly<Record<string, MediaSource>>;
  readonly audioEnvelope?: PreparedAudioEnvelope;
}
/** 点击坐标位于源窗口的归一化空间，tick 从素材起点计数。非媒体场景使用片段相对刻度。 */
export type MediaClicks = Readonly<Record<string, readonly (Point & { readonly tick: number })[]>>;
export type Ink = keyof Pick<WorkVisualTheme, 'foreground' | 'accent' | 'background'>;
export interface TextPart {
  kind: 'text';
  box: Box;
  text: string;
  fontPx: number;
  ink: Ink;
  opacity: number;
  key?: string;
  clipBox?: Box;
  fontFamily?: 'mono' | 'sans';
  fontWeight?: number;
  colorHex?: string;
  textAnchor?: 'start' | 'middle' | 'end';
  /** 字幕副行独立居中排字，关键词可使用影院发光效果。 */
  subtitleLine?: 'secondary';
  /** 多行字幕的行索引（0 起）；缺省或 0 表示首行，渲染层按行独立居中排字。 */
  subtitleRow?: number;
  subtitleHighlight?: true;
  /** 窗口栏和行号允许使用辅助字号，超框仍参与质检。 */
  chrome?: boolean;
}
export interface RectPart {
  kind: 'rect';
  box: Box;
  ink: Ink;
  opacity: number;
  rx?: number;
  stroke?: Ink;
  strokeOpacity?: number;
  strokeWidth?: number;
  fillHex?: string;
  /** 使用成片主题色在矩形内绘制柔和的对角渐变。 */
  gradientTo?: Ink;
}
export type Part =
  | TextPart
  | RectPart
  | {
      kind: 'path';
      d: string;
      ink: Ink;
      progress: number;
      strokePx: number;
      opacity: number;
      arrowEnd?: boolean;
      strokeLinecap?: 'round';
      dashed?: boolean;
    }
  | { kind: 'formula'; box: Box; fontPx: number; html: string; opacity: number }
  | { kind: 'svg'; markup: string; opacity: number };
export interface FrameElement {
  id: string;
  kind: PrimitiveObject['kind'] | 'subtitle' | 'custom_scene';
  /** SVG 合成层按样式绘制描边，仅影院字幕叠加渐变。 */
  subtitleStyle?: 'cinema' | 'kinetic_bold';
  morphId?: string;
  morph?: { stageBox: Box; rotationDegrees: number };
  box: Box;
  width: number;
  height: number;
  opacity: number;
  /**
   * 为 true 时声明该元素是实心不透明底板（如全画幅原理模板底板）：
   * 自身不按前景卡片报安全区或重叠；当所在图层完全不透明且混合模式为 normal 时，
   * 被其可见多边形完全覆盖的下层前景元素不再参与安全区、字号、截断与重叠判定。
   */
  opaqueBackdrop?: boolean;
  parts: Part[];
  actions: { id: string; kind: SemanticAction['kind']; progress: number }[];
}
/** 求值帧只携带当前可见的特效，调色已折为可直接合成的 4×5 sRGB 矩阵与图层暗角。 */
export type FrameEffect = { id: string; targetElementId?: string } & (
  | {
      kind: 'color_grade';
      preset: ColorGradePresetId;
      matrix: readonly number[];
      vignette: number;
    }
  | { kind: 'zoom'; scale: number; center: Point }
  | { kind: 'focus'; box: Box; dim: number }
  | { kind: 'privacy'; box: Box; mode: 'blur' | 'mask' }
  | (Pick<Extract<EffectSpec, { kind: 'annotation' }>, 'kind' | 'shape' | 'label' | 'color'> & {
      box: Box;
      paths: readonly string[];
      progress: number;
    })
  | { kind: 'cursor'; point: Point; ripples: readonly { point: Point; progress: number }[] }
);
/** 为宿主解码器指定源帧，imageBox 是完整未裁素材在画布上的位置。 */
export interface FrameMedia {
  assetId: string;
  sourceFrame: FrameIndex;
  sourceTick: number;
  fit: Transform['fit'];
  crop: NormalizedRect;
  imageBox: Box;
  visibleBox: Box;
  backgroundBox: Box;
}
/** 为浏览器侧 SurfaceHost（Canvas 2D / Three.js）描述单帧求值参数，不携带任何 DOM 或 WebGL 对象。 */
export interface FrameSurface {
  readonly clipId: string;
  readonly path: string;
  readonly runtime: 'canvas2d' | 'three';
  readonly frameIndex: FrameIndex;
  readonly localFrame: number;
  readonly totalFrames: number;
  readonly progress: number;
  readonly timeSec: number;
  readonly width: number;
  readonly height: number;
  readonly fps: Readonly<RationalFps>;
  readonly theme: Readonly<WorkVisualTheme>;
  readonly props: Readonly<Record<string, unknown>>;
  /** 片段在作品时间轴上的起点秒数，用于将固化音频包络映射到片段局部时间。 */
  readonly clipStartSec?: number;
  readonly audioEnvelope?: PreparedAudioEnvelope;
}
export interface FrameLayer {
  /** 旧代码在转场延续阶段越界时重算末帧，供抽帧审片提示导演。 */
  transitionFallback?: boolean;
  /** HTML 显式声明 false 时，叠加轨的全幅外壳不遮蔽下层目标，前景盒仍逐个质检。 */
  opaqueBackdrop?: boolean;
  /** 首轮求值仅提供未推近的净化界面；有离屏结果后再按纯函数合成镜头和排版问题。 */
  htmlProbe?: HtmlLayoutProbe;
  htmlIssues?: LayoutIssue[];
  clipId: string;
  trackId: string;
  trackKind: TrackKind;
  kind: ClipPayload['kind'];
  box: Box;
  rotationDegrees: number;
  opacity: number;
  blendMode: Transform['blendMode'];
  offsetX: number;
  offsetY: number;
  wipe: number;
  /** 擦除时在最终画布上的可见矩形。 */
  wipeRect?: Box;
  /** 像素粗切转场时的块尺寸（像素，大于 1 时生效）。 */
  transitionPixelate?: number;
  /** 中缝劈开转场时的 SVG 路径裁剪轮廓。 */
  transitionClipPath?: string;
  /** 百叶错峰转场时的多条带裁剪矩形集合。 */
  transitionClipRects?: readonly Box[];
  /** 围绕镜头中心的转场缩放，独立于镜头内的推近特效。 */
  transitionScale: number;
  /** 最终画布水平、垂直两轴的高斯模糊半径，单位为像素。 */
  transitionBlur?: Point;
  transitionId?: string;
  /** 同帧参与多处转场时保留先前的配对，最后一处仍由 transitionId 给出。 */
  precedingTransitionIds?: string[];
  elements: FrameElement[];
  effects: FrameEffect[];
  media?: FrameMedia;
  /** 代码画面（HTML / SVG）内嵌 `lt-asset://` 素材的本帧精确源帧请求表。 */
  inlineMedia?: readonly InlineMediaRequest[];
  /** Canvas 2D 或 Three.js 自定义画面的声明式渲染描述符，由预览与离屏宿主按统一协议光栅化。 */
  surface?: FrameSurface;
}
/** 全屏光效按作品转场顺序叠放。历史过黑、过白仅携带颜色和不透明度。 */
export type TransitionOverlay =
  | { kind?: 'solid'; color: string; opacity: number }
  | { kind: 'light_leak' | 'film_flash'; color: string; opacity: number; progress: number };
/** 抽帧结果含渲染与检查共用的几何数据，切换工作台主题无需重新求值。 */
export interface EvaluatedFrame {
  frameIndex: FrameIndex;
  tick: number;
  viewport: FrameViewport;
  theme: Readonly<WorkVisualTheme>;
  layers: FrameLayer[];
  /** 导出已按宿主转场滤波，不再对整个合成帧重复曝光。 */
  transitionExposed?: boolean;
  dipOverlays?: TransitionOverlay[];
}
/** 与帧质检工具返回的单条问题使用同一契约。 */
export type LayoutIssue = ReturnType<typeof LayoutIssueSchema.parse>;
