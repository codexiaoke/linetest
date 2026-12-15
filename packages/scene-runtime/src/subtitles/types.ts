import type { AspectRatio, NarrationWord, WorkVisualTheme } from '@linetest/contracts';

/** 单屏字幕分屏结果，保留行内 `**高亮**` 标记并在绝对刻度区间内左闭右开生效。 */
export interface SubtitlePage {
  /** 本屏主字幕文本，被跨屏拆开的 `**高亮**` 会在两屏分别闭合。 */
  readonly text: string;
  /** 可选双语副文，仅输入提供非空 `secondaryText` 且本屏分得内容时存在。 */
  readonly secondaryText?: string;
  /** 本屏起始绝对刻度（包含）。 */
  readonly startTick: number;
  /** 本屏结束绝对刻度（不含）。 */
  readonly endTick: number;
}

/** 字幕分屏纯函数入参；所有刻度均为整数 Tick，词级时间戳相对于片段起点 `startTick`。 */
export interface PaginateSubtitleInput {
  /** 旁白主文本，可含 `**关键词**` 行内高亮标记与显式换行。 */
  readonly text: string;
  /** 可选双语副文，会按主文本屏数与标点或字数比例同步切分。 */
  readonly secondaryText?: string | undefined;
  /** 可选词级时间戳列表，刻度相对于本片段的 `startTick`。 */
  readonly words?: readonly NarrationWord[] | undefined;
  /** 片段在时间轴上的起始绝对刻度。 */
  readonly startTick: number;
  /** 片段在时间轴上的结束绝对刻度。 */
  readonly endTick: number;
  /** 目标画幅，决定每屏宽度上限。 */
  readonly aspectRatio: AspectRatio;
  /** 可选覆盖每屏最大折算字宽（em）。 */
  readonly maxEmPerScreen?: number | undefined;
  /** 可选覆盖每屏最大行数。 */
  readonly maxLines?: number | undefined;
  /** 可选覆盖单屏最短停留时长（ticks）。 */
  readonly minPageDurationTicks?: number | undefined;
}

/** 推算字幕占用区边界时的可选约束。 */
export interface SubtitleOccupiedBoundsOptions {
  /** 指定单一字幕样式；省略时取所有样式（cinema / pill / bar）中的最大高度占用。 */
  readonly subtitleStyle?: WorkVisualTheme['subtitleStyle'];
  /** 主字幕最大行数；缺省按 `SUBTITLE_PAGINATION_LIMITS[aspectRatio].maxLines`（当前为 2 行）。 */
  readonly mainLines?: number;
  /** 可选双语副文最大行数（默认 0，不含双语副文）。 */
  readonly secondaryLines?: number;
  /** 多字幕轨叠加时的额外底部偏移像素（默认 0）。 */
  readonly bottomOffsetPx?: number;
}

/** 字幕占用区几何边界（像素坐标与归一化画幅比例），供模板安全区推导与质检共用。 */
export interface SubtitleOccupiedBounds {
  /** 字幕占用区上沿 Y 坐标（像素，从画幅顶部算起）。 */
  readonly topPx: number;
  /** 字幕占用区下沿 Y 坐标（像素，即 `safeArea(viewport)` 下沿扣除 `bottomOffsetPx`）。 */
  readonly bottomPx: number;
  /** 字幕框自身最大高度（像素）。 */
  readonly heightPx: number;
  /** 从画幅底边到字幕上沿的总占用高度（像素，`viewport.heightPx - topPx`）。 */
  readonly bottomReservePx: number;
  /** 字幕占用区上沿占画幅高度的比例（`topPx / viewport.heightPx`）。 */
  readonly topRatio: number;
  /** 画幅底部到字幕上沿的归一化占用比例（`bottomReservePx / viewport.heightPx`）。 */
  readonly bottomReserveRatio: number;
}
