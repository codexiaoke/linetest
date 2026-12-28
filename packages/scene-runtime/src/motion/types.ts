import type { actrig } from './actrig.js';
import type { DampedOscillatorOptions } from './audio-reactive.js';
import type {
  ExchangeSlotOptions,
  ExchangeSlotState,
  Pose2D,
  RowOffsetsOptions,
  TextLineSlot,
  TextLineSlotInput,
} from './craft-primitives.js';
import type { SpringConfig, SpringOptions, SpringPopOptions } from './spring.js';
export type {
  DampedOscillatorOptions,
  PreparedAudioEnvelope,
  SceneAudioReactive,
} from './audio-reactive.js';
export type {
  ExchangeSlotOptions,
  ExchangeSlotState,
  Pose2D,
  RowOffsetsOptions,
  TextLineSlot,
  TextLineSlotInput,
} from './craft-primitives.js';
export type { SpringConfig, SpringOptions, SpringPopOptions, SpringPreset } from './spring.js';
/** 确定性缓动曲线名称，均在闭区间 [0, 1] 上按纯函数采样。 */
export type MotionEaseName =
  | 'linear'
  | 'snappy'
  | 'smooth'
  | 'easeOutCubic'
  | 'easeInOutCubic'
  | 'easeOutQuart'
  | 'easeInOutQuart'
  | 'easeOutExpo'
  | 'easeInOutExpo'
  | 'easeOutBack'
  | 'easeOutElastic';

/** 确定性伪随机数生成器，用于替代 Math.random()，相同种子在任意帧与平台产出一致序列。 */
export interface DeterministicRng {
  /** 返回 [0, 1) 均匀分布浮点数。 */
  next(): number;
  /** 返回 [min, max) 区间浮点数。 */
  range(min: number, max: number): number;
  /** 返回 [min, max] 闭区间整数。 */
  int(min: number, max: number): number;
  /** 从非空数组中确定性地选取一项。 */
  pick<T>(items: readonly T[]): T;
  /** 基于 Box-Muller 变换的确定性标准正态分布采样（均值 0，方差 1）。 */
  gaussian(): number;
}

/** 轻量级 3D 透视投影配置，供纯 SVG / Canvas 2D 画面绘制 3D 线框与点阵。 */
export interface Project3DOptions {
  readonly fov?: number;
  readonly distance?: number;
  readonly cx?: number;
  readonly cy?: number;
  readonly rotX?: number;
  readonly rotY?: number;
  readonly rotZ?: number;
}

/** 标量关键帧节点：按绝对秒数 `at` 定义目标值及进入本段的缓动曲线。 */
export interface ScalarKeyframe {
  readonly at: number;
  readonly value: number;
  readonly ease?: MotionEaseName;
}

/** 2D 虚拟相机关键帧：以画幅归一化焦点 `(x, y)`、缩放倍率 `zoom` 与旋转角 `rotate`（弧度）驱动连续运镜。 */
export interface Camera2DKeyframe {
  readonly at: number;
  readonly x?: number;
  readonly y?: number;
  readonly zoom?: number;
  readonly rotate?: number;
  readonly ease?: MotionEaseName;
}

/** 当前帧采样的 2D 虚拟相机状态，附带直接应用到 Canvas 2D 上下文的变换方法。 */
export interface Camera2DState {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
  readonly rotate: number;
  /** 将当前虚拟相机视口应用到 Canvas 2D 上下文（调用方需自行配对 save / restore）。 */
  apply(
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    width: number,
    height: number,
  ): void;
}

/** HTML 镜头绕 X、Y、Z 轴的角度（度），每轴限制在 ±30°，非有限数归零。 */
export interface CameraTilt {
  readonly pitch?: number;
  readonly yaw?: number;
  readonly roll?: number;
}

/** 坐标镜头按秒升序排列。省略的轴沿用上一帧，ease 控制进入这一帧的曲线。 */
export type CameraKeyframe = Omit<Camera2DKeyframe, 'rotate'> & CameraTilt;

/** 可直接交给 HTML 镜头的归一化焦点和倍率。 */
export type CameraPosition = Pick<Camera2DState, 'x' | 'y' | 'zoom'> & {
  readonly tilt?: CameraTilt;
};

/** 非焦点元素的不透明度下限及单侧淡变秒数。 */
export interface SpotlightDimOptions {
  readonly dimOpacity?: number;
  readonly fadeSec?: number;
}

/** 光标路径关键帧：按秒数描述归一化屏幕坐标与点击触发点。 */
export interface PointerStep {
  readonly at: number;
  readonly x: number;
  readonly y: number;
  readonly click?: boolean;
  readonly ease?: MotionEaseName;
}

/** 当前帧采样的光标位置与点击反馈状态。 */
export interface PointerState {
  readonly x: number;
  readonly y: number;
  readonly visible: boolean;
  /** 点击瞬间按下深度 [0, 1]，用于光标微缩按压反馈。 */
  readonly pressing: number;
  /** 点击扩散波纹进度 [0, 1]，0 表示当前无波纹。 */
  readonly clickRipple: number;
}

/** 挤压拉伸（Squash & Stretch）物理采样结果，保持视觉体积近似守恒。 */
export interface SquashStretchState {
  readonly scaleX: number;
  readonly scaleY: number;
  readonly offsetY: number;
}

/** 线性区间重映射参数元组，保持公开六参调用签名完全兼容。 */
export type RemapArgs = [
  value: number,
  inMin: number,
  inMax: number,
  outMin: number,
  outMax: number,
  clamped?: boolean,
];

/** 按秒错峰参数元组，保持公开六参调用签名完全兼容。 */
export type StaggerTimeArgs = [
  index: number,
  timeSec: number,
  startSec: number,
  stepSec: number,
  durationSec: number,
  ease?: MotionEaseName,
];

/** 挤压拉伸采样可选参数。 */
export interface SquashStretchOptions {
  readonly durationSec?: number;
  readonly squashX?: number;
  readonly squashY?: number;
  readonly jumpHeight?: number;
}

/** 缓动可统一指定或逐段指定，默认线性。 */
export interface InterpolateOptions {
  readonly ease?: MotionEaseName | readonly MotionEaseName[];
  readonly clamp?: boolean;
}

/** 注入所有自定义画面运行时的冻结动效标准库，全部为无副作用纯函数。 */
export interface MotionToolkit {
  /** 人体动作在 setup 中解析，renderFrame 按本地秒数独立采样。 */
  readonly actrig: typeof actrig;
  readonly clamp: (value: number, min?: number, max?: number) => number;
  readonly lerp: (a: number, b: number, t: number) => number;
  readonly smoothstep: (edge0: number, edge1: number, x: number) => number;
  readonly remap: (...args: RemapArgs) => number;
  readonly segment: (progress: number, start: number, end: number) => number;
  /** 秒级节拍器：返回 `timeSec` 在 `[startSec, startSec + durationSec]` 的缓动进度 [0, 1]。 */
  readonly beat: (
    timeSec: number,
    startSec: number,
    durationSec: number,
    easeName?: MotionEaseName,
  ) => number;
  /** 秒级弹性出场器：在 `timeSec >= startSec` 后按阻尼弹簧展开，之前稳定为 0。 */
  readonly springAt: (
    timeSec: number,
    startSec: number,
    options?: { stiffness?: number; damping?: number; mass?: number },
  ) => number;
  readonly keyframes: (timeSec: number, frames: readonly ScalarKeyframe[]) => number;
  readonly camera2d: (timeSec: number, frames: readonly Camera2DKeyframe[]) => Camera2DState;
  readonly squashStretch: (
    timeSec: number,
    startSec: number,
    options?: SquashStretchOptions,
  ) => SquashStretchState;
  readonly pointerPath: (timeSec: number, steps: readonly PointerStep[]) => PointerState;
  readonly cameraSequence: (
    timeSec: number,
    keyframes: readonly CameraKeyframe[],
  ) => CameraPosition;
  readonly springPop: (timeSec: number, startSec: number, options?: SpringPopOptions) => number;
  readonly spotlightDim: (
    timeSec: number,
    startSec: number,
    endSec: number,
    options?: SpotlightDimOptions,
  ) => number;
  readonly stagger: {
    (progress: number, index: number, count: number, span?: number): number;
    (...args: StaggerTimeArgs): number;
  };
  readonly envelope: (progress: number, enterEnd?: number, exitStart?: number) => number;
  readonly ease: (name: MotionEaseName, progress: number) => number;
  /** 保留旧模板毫秒调用，传起始秒数时使用支持时长与值域的弹簧。 */
  readonly spring: {
    (elapsedMs: number, options?: SpringPopOptions): number;
    (timeSec: number, startSec: number, options?: SpringOptions): number;
  };
  /** 自然落定秒数按误差包络计算，与帧率无关。 */
  readonly measureSpring: (config?: SpringConfig) => number;
  /** 输入严格递增。默认夹住两端，关闭后沿首尾段线性外推。 */
  readonly interpolate: (
    value: number,
    inputRange: readonly number[],
    outputRange: readonly number[],
    options?: InterpolateOptions,
  ) => number;
  /** 按顺序插值等数量的闭合 SVG 轮廓，进度夹到 [0, 1]，两端保留原路径字符串。 */
  readonly morphPath: (from: string, to: string, progress: number) => string;
  /** SVG 各子路径的弧长之和，移笔不计长度，非法路径抛错。 */
  readonly pathLength: (d: string) => number;
  /** 按弧长比例取点，u 夹到 [0, 1]，angle 为切线弧度，零长度时为 0。 */
  readonly pathPoint: (d: string, u: number) => { x: number; y: number; angle: number };
  /** 在弧长比例区间（默认 0 到 1）含端点等距取样，正整数 count 上限 2048，单点取起点。 */
  readonly pathPoints: (
    d: string,
    count: number,
    start?: number,
    end?: number,
  ) => { x: number; y: number }[];
  readonly createRng: (seed: string | number) => DeterministicRng;
  readonly noise2D: (x: number, y: number, seed?: number) => number;
  readonly fbm2D: (x: number, y: number, octaves?: number, seed?: number) => number;
  readonly hexToRgb: (hex: string) => {
    readonly r: number;
    readonly g: number;
    readonly b: number;
  };
  readonly withAlpha: (hex: string, alpha: number) => string;
  readonly mixHex: (hexA: string, hexB: string, t: number) => string;
  readonly project3D: (
    x: number,
    y: number,
    z: number,
    options?: Project3DOptions,
  ) => { readonly x: number; readonly y: number; readonly scale: number; readonly depth: number };
  /** 移动轮廓防碰撞排列：求解保持顺序与最小间距的最小平方偏移量。 */
  readonly rowOffsets: (
    edges: readonly (readonly [number, number])[],
    minGap: number,
    options?: RowOffsetsOptions,
  ) => number[];
  /** 2D 最小二乘相似变换拟合，用于跨镜锚点精确对齐。 */
  readonly fitPose: (
    localPoints: readonly (readonly [number, number])[],
    screenPoints: readonly (readonly [number, number])[],
  ) => Pose2D;
  /** 将局部点通过 `fitPose` 得到的 2D 相似变换映射到目标画布坐标。 */
  readonly applyPose: (pose: Pose2D, point: readonly [number, number]) => [number, number];
  /** 行内文字/图形让位交换：切点前撑开预留槽位，切点处利落切换并回落到新宽度。 */
  readonly exchangeSlot: (
    progress: number,
    oldWidth: number,
    newWidth: number,
    options?: ExchangeSlotOptions,
  ) => ExchangeSlotState;
  /** 计算一行文字与内嵌图形混合排列时的光学居中槽位。 */
  readonly textLineSlots: (
    items: readonly TextLineSlotInput[],
    centerX: number,
    gap: number,
    safe?: readonly [number, number],
  ) => TextLineSlot[];
  /** 精确解析求解分段线性外力驱动的二阶阻尼谐振子，适合声音或节拍驱动物理微动。 */
  readonly dampedOscillator: (
    samples: readonly number[],
    sampleRateHz: number,
    timeSec: number,
    options?: DampedOscillatorOptions,
  ) => number;
}
