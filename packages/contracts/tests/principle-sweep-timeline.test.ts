import { describe, expect, it } from 'vitest';
import {
  PrincipleParamSweepPropsSchema,
  PrincipleTimelineBarsPropsSchema,
  validatePrincipleTemplateProps,
  VideoToolSchemas,
} from '../src/index.js';

describe('P3 原理模板契约：principle_param_sweep 与 principle_timeline_bars', () => {
  it('principle_param_sweep 接受合法点列参数并拒绝非法范围、非单调点列、表达式字段与越界数量', () => {
    const valid = {
      title: '草稿长度 k 与加速比',
      xAxis: { label: '草稿长度 k', min: 1, max: 8, ticks: [1, 2, 4, 6, 8] },
      yAxis: { label: '加速比', unit: '×' },
      series: [
        {
          label: 'α = 0.85',
          points: [
            [1, 1.68],
            [4, 2.74],
            [8, 2.51],
          ],
        },
        {
          label: 'α = 0.65',
          points: [
            [1, 1.5],
            [3, 1.88],
            [8, 1.45],
          ],
        },
      ],
      marker: { from: 1, to: 8, seriesIndex: 0, label: 'k' },
      annotations: {
        bands: [{ from: 5, to: 8, label: '收益递减区', tone: 'warning' }],
        points: [{ x: 4, seriesIndex: 0, label: '最优 k = 4', tone: 'positive' }],
      },
      beats: [0.2, 1.0, 2.0, 3.5, 5.2],
    };

    expect(PrincipleParamSweepPropsSchema.parse(valid)).toEqual(valid);
    expect(validatePrincipleTemplateProps('principle_param_sweep', valid)).toEqual({
      ok: true,
      data: valid,
    });

    // 拒绝表达式字段 formula（严禁表达式求值）
    const withFormula = validatePrincipleTemplateProps('principle_param_sweep', {
      ...valid,
      series: [
        {
          label: '非法',
          points: [
            [1, 1],
            [2, 2],
          ],
          formula: 'x*2',
        },
      ],
    });
    expect(withFormula.ok).toBe(false);
    if (!withFormula.ok) {
      expect(withFormula.message).toContain('未定义的字段');
      expect(withFormula.message).toContain('formula');
    }

    // 拒绝非单调递增 x 点列
    const badPointsOrder = validatePrincipleTemplateProps('principle_param_sweep', {
      ...valid,
      series: [
        {
          label: '乱序',
          points: [
            [1, 1.0],
            [4, 2.0],
            [3, 1.8],
          ],
        },
      ],
    });
    expect(badPointsOrder.ok).toBe(false);
    if (!badPointsOrder.ok) {
      expect(badPointsOrder.message).toContain('series[0].points[2][0]');
      expect(badPointsOrder.message).toContain('严格单调递增');
    }

    // 拒绝超出 3 条曲线与超出 40 个采样点
    const tooManySeries = validatePrincipleTemplateProps('principle_param_sweep', {
      ...valid,
      series: Array.from({ length: 4 }, (_, i) => ({
        label: `曲线${i + 1}`,
        points: [
          [1, 1],
          [8, 2],
        ],
      })),
    });
    expect(tooManySeries.ok).toBe(false);
    if (!tooManySeries.ok) expect(tooManySeries.message).toContain('3');

    const tooManyPoints = validatePrincipleTemplateProps('principle_param_sweep', {
      ...valid,
      series: [
        {
          label: '超长点列',
          points: Array.from({ length: 41 }, (_, i) => [1 + (i * 7) / 40, i * 0.1]),
        },
      ],
    });
    expect(tooManyPoints.ok).toBe(false);
    if (!tooManyPoints.ok) expect(tooManyPoints.message).toContain('40');

    // 拒绝点标注或区间带超过 4 个
    const tooManyBands = validatePrincipleTemplateProps('principle_param_sweep', {
      ...valid,
      annotations: {
        bands: Array.from({ length: 5 }, (_, i) => ({
          from: 1 + i,
          to: 2 + i,
          label: `区${i + 1}`,
        })),
      },
    });
    expect(tooManyBands.ok).toBe(false);
    if (!tooManyBands.ok) expect(tooManyBands.message).toContain('4');

    // 拒绝 marker 越界与非单调 beats
    const badMarker = validatePrincipleTemplateProps('principle_param_sweep', {
      ...valid,
      marker: { from: 0, to: 9, seriesIndex: 2 },
    });
    expect(badMarker.ok).toBe(false);
    if (!badMarker.ok) {
      expect(badMarker.message).toContain('marker.from');
      expect(badMarker.message).toContain('marker.to');
      expect(badMarker.message).toContain('marker.seriesIndex');
    }

    const badBeats = validatePrincipleTemplateProps('principle_param_sweep', {
      ...valid,
      beats: [0.5, 2.0, 1.5],
    });
    expect(badBeats.ok).toBe(false);
    if (!badBeats.ok) {
      expect(badBeats.message).toContain('beats[2]');
      expect(badBeats.message).toContain('单调不减');
    }
  });

  it('principle_timeline_bars 接受单组与对比模式并拒绝重叠段、超限泳道、非法 kind 与非单调 beats', () => {
    const valid = {
      title: '串行 vs 投机解码时间线',
      timeAxis: { label: '耗时', unit: 'ms', max: 40, ticks: [0, 10, 20, 30, 40] },
      lanes: [
        {
          label: '大模型串行',
          segments: [
            { start: 0, end: 10, label: '词1', kind: 'compute' },
            { start: 10, end: 20, label: '词2', kind: 'compute' },
          ],
        },
      ],
      compare: {
        baselineLabel: '串行',
        compareLabel: '投机',
        lanes: [
          {
            label: '草稿模型',
            segments: [
              { start: 0, end: 2, label: '草稿', kind: 'draft' },
              { start: 2, end: 12, kind: 'idle' },
            ],
          },
          {
            label: '大模型验收',
            segments: [
              { start: 0, end: 2, kind: 'idle' },
              { start: 2, end: 12, label: '并行验收', kind: 'accepted' },
            ],
          },
        ],
      },
      cursor: { from: 0, to: 20, label: '时刻' },
      annotations: [{ at: 12, label: '投机完成', tone: 'positive' }],
      summary: '同产出 2 词：提速 1.67×',
      beats: [0.2, 1.4, 2.8, 4.4],
    };

    expect(PrincipleTimelineBarsPropsSchema.parse(valid)).toEqual(valid);
    expect(validatePrincipleTemplateProps('principle_timeline_bars', valid)).toEqual({
      ok: true,
      data: valid,
    });

    // 拒绝同泳道时间段重叠
    const overlapping = validatePrincipleTemplateProps('principle_timeline_bars', {
      title: '段重叠测试',
      lanes: [
        {
          label: 'GPU',
          segments: [
            { start: 0, end: 10, kind: 'compute' },
            { start: 8, end: 15, kind: 'memory' },
          ],
        },
      ],
    });
    expect(overlapping.ok).toBe(false);
    if (!overlapping.ok) {
      expect(overlapping.message).toContain('重叠');
    }

    // 拒绝对比模式下两组总泳道数超过 6 条
    const tooManyCombined = validatePrincipleTemplateProps('principle_timeline_bars', {
      title: '泳道总数超限',
      lanes: Array.from({ length: 4 }, (_, i) => ({
        label: `基线${i + 1}`,
        segments: [{ start: 0, end: 10, kind: 'compute' }],
      })),
      compare: {
        baselineLabel: 'A',
        compareLabel: 'B',
        lanes: Array.from({ length: 3 }, (_, i) => ({
          label: `对比${i + 1}`,
          segments: [{ start: 0, end: 6, kind: 'draft' }],
        })),
      },
    });
    expect(tooManyCombined.ok).toBe(false);
    if (!tooManyCombined.ok) {
      expect(tooManyCombined.message).toContain('6');
    }

    // 拒绝非法 segment.kind 与超过 4 个标注
    const badKind = validatePrincipleTemplateProps('principle_timeline_bars', {
      title: '非法类型',
      lanes: [
        {
          label: 'GPU',
          segments: [{ start: 0, end: 10, kind: 'magic' }],
        },
      ],
    });
    expect(badKind.ok).toBe(false);
    if (!badKind.ok) {
      expect(badKind.message).toContain('lanes[0].segments[0].kind');
      expect(badKind.message).toContain('compute');
    }

    const badEnd = validatePrincipleTemplateProps('principle_timeline_bars', {
      title: '段终早于段起',
      lanes: [
        {
          label: 'GPU',
          segments: [{ start: 10, end: 5, kind: 'compute' }],
        },
      ],
    });
    expect(badEnd.ok).toBe(false);
    if (!badEnd.ok) expect(badEnd.message).toContain('严格大于起点');

    const badBeats = validatePrincipleTemplateProps('principle_timeline_bars', {
      ...valid,
      beats: [1.0, 0.5],
    });
    expect(badBeats.ok).toBe(false);
    if (!badBeats.ok) expect(badBeats.message).toContain('单调不减');
  });

  it('propose_scene_template 输入 Schema 对 P3 两个模板执行严格校验', () => {
    const schema = VideoToolSchemas.propose_scene_template.input;

    const badSweep = schema.safeParse({
      summary: '非法曲线',
      templateId: 'principle_param_sweep',
      startTick: 0,
      props: { title: '缺轴与曲线' },
    });
    expect(badSweep.success).toBe(false);
    if (!badSweep.success) {
      const msg = badSweep.error.issues.map((i) => i.message).join('；');
      expect(msg).toContain('xAxis');
      expect(msg).toContain('series');
    }

    const badTimeline = schema.safeParse({
      summary: '非法时间线',
      templateId: 'principle_timeline_bars',
      startTick: 0,
      props: { title: '缺泳道' },
    });
    expect(badTimeline.success).toBe(false);
    if (!badTimeline.success) {
      const msg = badTimeline.error.issues.map((i) => i.message).join('；');
      expect(msg).toContain('lanes');
    }
  });
});
