/**
 * Linetest 原理模板库基础常量与几何、主题、节拍、字体数据结构定义。
 */

/** 模板安全区下沿与 2 行字幕上沿之间的最小视觉呼吸间距（1080p 短边基准像素）。 */
export const PRINCIPLE_SUBTITLE_GAP_PX = 24;

/** dip 过渡中旧阶段淡出结束的比例点（前半段淡出，保留对称纯底板谷底，避免任意帧两阶段叠影）。 */
export const PRINCIPLE_STAGE_DIP_OUT_END_RATIO = 0.44;
/** dip 过渡中新阶段淡入开始的比例点（后半段淡入，与淡出段严格互斥）。 */
export const PRINCIPLE_STAGE_DIP_IN_START_RATIO = 0.56;

/** 中文避头（禁止出现在行首）的标点与后置符号集合。 */
export const PRINCIPLE_WRAP_NO_START_CHARS =
  '，。、；：！？）》】」』〉〕〗〙〛”’…—～·,.;:!?)]}%‰℃°';

/** 中文避尾（禁止孤立留在行尾）的开括号与前置符号集合。 */
export const PRINCIPLE_WRAP_NO_END_CHARS = '（《【「『〈〔〖〘〚“‘([{￥$¥£€';

/** 二维矩形包围盒，用于布局计算与安全区单元测试。 */
export interface PrincipleRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 原理模板字号档位（按 1080p 短边折算：主标签/数值 >= 40px、次要说明 >= 28px、最小文字 >= 24px）。 */
export interface PrincipleFontSizes {
  readonly titlePx: number;
  readonly primaryPx: number;
  readonly secondaryPx: number;
  readonly minPx: number;
}

/** 原理模板横竖屏响应式布局网格。 */
export interface PrincipleLayoutGrid {
  readonly width: number;
  readonly height: number;
  readonly portrait: boolean;
  /** 以 1080 短边为 1.0 的比例因子，确保 720p/1080p/4K 相对视觉尺度一致。 */
  readonly unit: number;
  /** 2 行字幕在所有样式下最坏情况的占用区上沿 Y 像素（来自 `computeSubtitleOccupiedBounds`）。 */
  readonly subtitleTopPx: number;
  /** 模板安全区下沿到字幕上沿的呼吸间距（像素）。 */
  readonly subtitleGapPx: number;
  /** 从画幅底边扣除的总字幕净空高度（`subtitleBounds.bottomReservePx + subtitleGapPx`）。 */
  readonly subtitleReservePx: number;
  /** 全部前景内容必须遵守的安全边界（已扣除平台安全边距与底部字幕净空）。 */
  readonly safe: PrincipleRect;
  /** 顶部标题区。 */
  readonly header: PrincipleRect;
  /** 标题下方的主内容区。 */
  readonly main: PrincipleRect;
}

/** 多阶段原理模板在任意时刻 `timeSec` 的确定性 dip 过渡求值结果（任意帧至多只显示一个阶段）。 */
export interface ResolvedPrincipleStageState {
  /** 逻辑上已进入的当前阶段索引（`t >= stages[activeIndex].at` 的最大索引）。 */
  readonly activeIndex: number;
  /** 逻辑当前阶段内的局部时刻（秒，相对该阶段 `at`）。 */
  readonly activeLocalTimeSec: number;
  /** 逻辑当前阶段的总时长（秒）。 */
  readonly activeDurationSec: number;
  /**
   * 本帧唯一可见并绘制的阶段索引：
   * - `steady`：`activeIndex`（`alpha = 1`）；
   * - `fade_out`：`activeIndex - 1`（旧阶段定格淡出，`alpha` 由 1 缓动降至 0）；
   * - `dip_floor`：`null`（过渡谷底最暗点，`alpha = 0`，仅留背景底板不绘制任何阶段前景）；
   * - `fade_in`：`activeIndex`（新阶段淡入，`alpha` 由 0 缓动升至 1）。
   */
  readonly visibleIndex: number | null;
  /** 当前可见阶段的局部时刻（秒）；`visibleIndex === null` 时为 0。 */
  readonly visibleLocalTimeSec: number;
  /** 当前可见阶段的总时长（秒）；`visibleIndex === null` 时为 0.5。 */
  readonly visibleDurationSec: number;
  /** 当前帧所处过渡相位。 */
  readonly phase: 'steady' | 'fade_out' | 'dip_floor' | 'fade_in';
  /** 当前可见阶段的前景透明度（`0..1`）；`dip_floor` 为 0，`steady` 为 1。 */
  readonly alpha: number;
}

/** 由作品 `theme` 派生的完整语义调色板，兼容暗底与亮底成片主题的高对比度要求。 */
export interface PrinciplePalette {
  readonly dark: boolean;
  readonly bg: string;
  readonly bgTop: string;
  readonly bgBottom: string;
  readonly ink: string;
  readonly muted: string;
  readonly subtle: string;
  readonly accent: string;
  readonly accentSoft: string;
  readonly accentBorder: string;
  readonly panel: string;
  readonly panelAlt: string;
  readonly edge: string;
  readonly positive: string;
  readonly positiveSoft: string;
  readonly negative: string;
  readonly negativeSoft: string;
  readonly warning: string;
  readonly warningSoft: string;
  readonly info: string;
  readonly infoSoft: string;
  readonly fontFamily: string;
}

/** 简单上下标解析分段结果。 */
export type MathRun =
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'script'; readonly sup?: string; readonly sub?: string };

/** 将数值钳位到 `[lo, hi]` 闭区间内。 */
export function clampNum(v: number, lo = 0, hi = 1): number {
  return Math.max(lo, Math.min(hi, v));
}

/** 判断两个矩形在外扩 `pad` 像素后是否相交。 */
export function principleRectsOverlap(a: PrincipleRect, b: PrincipleRect, pad = 6): boolean {
  return (
    a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
  );
}
