import type { CameraPosition, CameraTilt, PointerStep } from '../motion/types.js';

/** 目标镜头单边留白为视口比例，省略倍率时在验收过的三倍清晰度范围内自适应。 */
export type HtmlCamera =
  | CameraPosition
  | {
      readonly tilt?: CameraTilt;
      readonly target: string;
      readonly zoom?: number;
      readonly padding?: number;
    };

/** 仅由未绑定几何快照的求值生成，供宿主准备。净化标记不携带光标和镜头运动。 */
export interface HtmlLayoutProbe {
  /** 仅在到达目标之后附带该时刻的净化布局，跳帧无需先播放到点击帧。 */
  readonly arrival?: Pick<HtmlLayoutProbe, 'svg' | 'scrolls'>;
  readonly svg: string;
  /** 当前布局是否参与合成。只有航点需要测量时，播放无需逐帧测动态页面。 */
  readonly required: boolean;
  readonly scrolls: readonly { id: string; target: string; align: 'start' | 'center' | 'end' }[];
}

/** 光标路径只读取静态输入，时长单位为秒，与当前抽帧位置无关。 */
export interface HtmlScenePointerContext {
  readonly width: number;
  readonly height: number;
  readonly durationSec: number;
  readonly props: Readonly<Record<string, unknown>>;
}

/** 作者按片段内秒数指定归一化坐标或元素中心，缓动作用于到达该步前的移动。 */
export type HtmlScenePointerStep =
  | (PointerStep & { readonly target?: never })
  | (Omit<PointerStep, 'x' | 'y'> & {
      readonly target: string;
      readonly x?: never;
      readonly y?: never;
    });

/** 点击时刻为片段相对秒数。目标步的 x、y 是回退坐标，不涉及 DOM 测量。 */
export interface HtmlSceneClick {
  readonly at: number;
  readonly x: number;
  readonly y: number;
  readonly target?: string;
}

/** 传给 renderFrame 的只读交互状态，所有查询均以当前帧的片段相对时间为准。 */
export interface HtmlSceneUi {
  readonly clicks: readonly HtmlSceneClick[];
  /** 滚动容器的唯一内容层由宿主移动；返回向上滚动的 CSS 像素，at、duration 为片段秒数。 */
  readonly scrollTo: (
    containerId: string,
    targetId: string,
    options: { at: number; duration: number; align?: 'start' | 'center' | 'end' },
  ) => number;
  readonly pressed: (id: string) => boolean;
  /** 最近一次点击的秒数，首次点击前为 undefined。 */
  readonly clickedAt: (id: string) => number | undefined;
  /** 距最近一次点击的秒数，首次点击前为 -1。 */
  readonly since: (id: string) => number;
}

/** 交互指示器外观：cursor 适合桌面软件演示，touch 为移动端半透明指尖光圈与点击波纹。 */
export type HtmlPointerStyle = 'cursor' | 'touch';

/** 局部强调以片段相对秒数指定有效区间，目标对应 data-lt-id。 */
export interface HtmlSceneHighlight {
  readonly target: string;
  readonly kind: 'glow' | 'sweep';
  readonly from: number;
  readonly to: number;
}
