import type { PrincipleTimelineBarsProps } from '@linetest/contracts';
import { computePrincipleLayout } from './principle-template-base.js';
import {
  buildTimelineBarsLayout,
  computeTimelineMetrics,
  type TimelineBarsFontSizes,
  type TimelineBarsLayout,
  type TimelineBarsLayoutProps,
  type TimelineComparisonMetrics,
  type TimelineLaneLayout,
  type TimelineSegmentLayout,
} from './layouts/timeline-bars-layout.js';
import timelineBarsSource from './sources/timeline-bars.tpl.js?raw';

export {
  computeTimelineMetrics,
  type TimelineBarsFontSizes,
  type TimelineBarsLayout,
  type TimelineComparisonMetrics,
  type TimelineLaneLayout,
  type TimelineSegmentLayout,
};

/** 时间线/甘特条默认演示参数（供左侧元素库一键插入，严格通过 Zod Schema）。 */
export const PRINCIPLE_TIMELINE_BARS_DEFAULTS: PrincipleTimelineBarsProps = {
  title: '串行解码 vs 投机解码：同比例尺耗时对比',
  timeAxis: { label: '累计耗时', unit: 'ms', max: 40, ticks: [0, 10, 20, 30, 40] },
  lanes: [
    {
      label: '大模型（串行）',
      segments: [
        { start: 0, end: 10, label: '词 1 · 10ms', kind: 'compute' },
        { start: 10, end: 20, label: '词 2 · 10ms', kind: 'compute' },
        { start: 20, end: 30, label: '词 3 · 10ms', kind: 'compute' },
        { start: 30, end: 40, label: '词 4 · 10ms', kind: 'compute' },
      ],
    },
  ],
  compare: {
    baselineLabel: '串行解码（逐词 4 趟）',
    compareLabel: '投机解码（4 格草稿 + 1 趟验收）',
    speedupLabel: '理论加速比',
    lanes: [
      {
        label: '小模型打草稿',
        segments: [
          { start: 0, end: 1, label: '1', kind: 'draft' },
          { start: 1, end: 2, label: '2', kind: 'draft' },
          { start: 2, end: 3, label: '3', kind: 'draft' },
          { start: 3, end: 4, label: '4', kind: 'draft' },
          { start: 4, end: 14, label: '等待验收', kind: 'idle' },
        ],
      },
      {
        label: '大模型并行验收',
        segments: [
          { start: 0, end: 4, label: '空闲', kind: 'idle' },
          { start: 4, end: 14, label: '并行验 4 格 · 10ms', kind: 'accepted' },
        ],
      },
    ],
  },
  cursor: { from: 0, to: 40, label: '时刻' },
  annotations: [
    { at: 14, label: '投机一轮结束 14ms', tone: 'positive' },
    { at: 40, label: '串行 4 词结束 40ms', tone: 'warning' },
  ],
  summary: '同产出 4 词：投机 14 ms，提速 2.86×',
};

/** 返回 `principle_timeline_bars` 的规范节拍步数（支持 `lane` 与 `segment` 两种粒度）。 */
export function timelineBarsStepCount(
  props: Pick<
    PrincipleTimelineBarsProps,
    'lanes' | 'compare' | 'cursor' | 'stepMode' | 'annotations' | 'summary'
  >,
): number {
  const hasEndStep =
    Boolean(props.compare) || Boolean(props.summary) || (props.annotations?.length ?? 0) > 0;
  if (props.stepMode === 'segment') {
    let segTotal = 0;
    for (const lane of props.lanes) segTotal += lane.segments.length;
    if (props.compare) {
      for (const lane of props.compare.lanes) segTotal += lane.segments.length;
    }
    return Math.max(1, segTotal) + (props.cursor ? 1 : 0) + (hasEndStep ? 1 : 0);
  }
  if (props.compare) {
    // 对比模式：基准组 1 + 对比组 1 + 可选游标 1 + 对比结论与标注 1
    return 2 + (props.cursor ? 1 : 0) + 1;
  }
  return props.lanes.length + (props.cursor ? 1 : 0) + (hasEndStep ? 1 : 0);
}

/** 计算 `principle_timeline_bars` 横竖屏下全部泳道、段条、计时 HUD、标注与对比汇总的包围盒。 */
export function computeTimelineBarsLayout(
  width: number,
  height: number,
  props: TimelineBarsLayoutProps,
): TimelineBarsLayout {
  return buildTimelineBarsLayout(computePrincipleLayout(width, height), props);
}

/** `principle_timeline_bars` 的 Canvas 2D 纯帧渲染主体源码（拼接在 `PRINCIPLE_SHARED_PRELUDE` 之后）。 */
export const PRINCIPLE_TIMELINE_BARS_BODY = timelineBarsSource;
