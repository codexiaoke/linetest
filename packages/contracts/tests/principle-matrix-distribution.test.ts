import { describe, expect, it } from 'vitest';
import {
  PrincipleDistributionComparePropsSchema,
  PrincipleMatrixGridPropsSchema,
  validatePrincipleTemplateProps,
  VideoToolSchemas,
} from '../src/index.js';

describe('principle_matrix_grid 与 principle_distribution_compare 严格参数契约', () => {
  it('principle_matrix_grid 接受简写与二维单元格数组，并拒绝维度错配、非法简写、越界分区与非单调 beats', () => {
    const validShorthand = {
      title: '因果掩码矩阵',
      rowLabel: '预测位置',
      colLabel: '输入前文',
      rows: ['明天', '转', '晴'],
      cols: ['原文', '明天', '转'],
      cells: ['1 x x', '1 1 x', '1 1 1'],
      regions: [
        {
          rowStart: 1,
          rowEnd: 1,
          colStart: 0,
          colEnd: 1,
          label: '验「转」',
          note: '仅看前两格',
          tone: 'accent',
        },
      ],
      steps: 'region',
      legend: { active: '可见', masked: '遮挡' },
      beats: [0.4],
    };
    expect(PrincipleMatrixGridPropsSchema.parse(validShorthand)).toEqual(validShorthand);
    expect(validatePrincipleTemplateProps('principle_matrix_grid', validShorthand)).toEqual({
      ok: true,
      data: validShorthand,
    });

    const valid2D = {
      title: 'KV 缓存分块占用',
      rows: ['Req A', 'Req B'],
      cols: ['B0', 'B1', 'B2'],
      cells: [
        [{ state: 'accepted', text: 'P0' }, 'active', 'empty'],
        ['highlight', { state: 'rejected', text: '满' }, 'masked'],
      ],
      steps: 'diagonal',
      beats: [0.2, 0.8, 1.4, 2.0],
    };
    expect(PrincipleMatrixGridPropsSchema.parse(valid2D)).toEqual(valid2D);

    // 缺少必填字段
    const missing = validatePrincipleTemplateProps('principle_matrix_grid', { title: '空矩阵' });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.message).toContain('rows');
      expect(missing.message).toContain('cols');
      expect(missing.message).toContain('cells');
      expect(missing.message).toMatch(/[\u4e00-\u9fff]/);
    }

    // rows 超过 12 行
    const tooManyRows = validatePrincipleTemplateProps('principle_matrix_grid', {
      title: '超限行',
      rows: Array.from({ length: 13 }, (_, i) => `R${i}`),
      cols: ['C0'],
      cells: Array.from({ length: 13 }, () => '1'),
    });
    expect(tooManyRows.ok).toBe(false);
    if (!tooManyRows.ok) {
      expect(tooManyRows.message).toContain('12');
    }

    // 简写列数不匹配
    const colMismatch = validatePrincipleTemplateProps('principle_matrix_grid', {
      ...validShorthand,
      cells: ['1 x', '1 1 x', '1 1 1'],
    });
    expect(colMismatch.ok).toBe(false);
    if (!colMismatch.ok) {
      expect(colMismatch.message).toContain('cells[0]');
      expect(colMismatch.message).toContain('cols');
    }

    // 非法简写字符
    const badChar = validatePrincipleTemplateProps('principle_matrix_grid', {
      ...validShorthand,
      cells: ['1 ? x', '1 1 x', '1 1 1'],
    });
    expect(badChar.ok).toBe(false);
    if (!badChar.ok) {
      expect(badChar.message).toContain('?');
    }

    // region 越界
    const badRegion = validatePrincipleTemplateProps('principle_matrix_grid', {
      ...validShorthand,
      regions: [{ rowStart: 0, rowEnd: 5, colStart: 0, colEnd: 1, label: '越界' }],
    });
    expect(badRegion.ok).toBe(false);
    if (!badRegion.ok) {
      expect(badRegion.message).toContain('regions[0].rowEnd');
      expect(badRegion.message).toContain('越界');
    }

    // steps = region 但缺少 regions
    const missingRegions = validatePrincipleTemplateProps('principle_matrix_grid', {
      title: '无分区',
      rows: ['R0'],
      cols: ['C0'],
      cells: ['1'],
      steps: 'region',
    });
    expect(missingRegions.ok).toBe(false);
    if (!missingRegions.ok) {
      expect(missingRegions.message).toContain('steps');
      expect(missingRegions.message).toContain('regions');
    }

    // beats 非单调
    const badBeats = validatePrincipleTemplateProps('principle_matrix_grid', {
      ...validShorthand,
      beats: [1.5, 0.8],
    });
    expect(badBeats.ok).toBe(false);
    if (!badBeats.ok) {
      expect(badBeats.message).toContain('beats[1]');
      expect(badBeats.message).toContain('单调不减');
    }
  });

  it('principle_distribution_compare 校验概率和 ±0.02 容差、长度匹配、残差前置条件、高光类别与 beats', () => {
    const valid = {
      title: '草稿与目标分布对比',
      categories: ['晴', '阴', '雨'],
      series: [
        { label: '目标 p(x)', values: [0.3, 0.5, 0.2] },
        { label: '草稿 q(x)', values: [0.6, 0.2, 0.2] },
      ],
      mode: 'stacked',
      residual: { label: '正残差重采样', show: true },
      highlight: { category: '晴', note: '草稿高估 2 倍，接受概率 50%' },
      beats: [0.4, 1.2, 2.0, 3.0, 4.2],
    };
    expect(PrincipleDistributionComparePropsSchema.parse(valid)).toEqual(valid);

    // 边界容差：和为 0.98 与 1.02 均允许
    expect(
      validatePrincipleTemplateProps('principle_distribution_compare', {
        title: '容差边界通过',
        categories: ['A', 'B'],
        series: [
          { label: '下界', values: [0.48, 0.5] },
          { label: '上界', values: [0.52, 0.5] },
        ],
      }).ok,
    ).toBe(true);

    // 超出 ±0.02 容差必须报中文错
    const badSumLow = validatePrincipleTemplateProps('principle_distribution_compare', {
      title: '概率和偏小',
      categories: ['A', 'B'],
      series: [{ label: '分布', values: [0.4, 0.57] }],
    });
    expect(badSumLow.ok).toBe(false);
    if (!badSumLow.ok) {
      expect(badSumLow.message).toContain('series[0].values');
      expect(badSumLow.message).toContain('0.02');
    }

    const badSumHigh = validatePrincipleTemplateProps('principle_distribution_compare', {
      title: '概率和偏大',
      categories: ['A', 'B'],
      series: [{ label: '分布', values: [0.55, 0.48] }],
    });
    expect(badSumHigh.ok).toBe(false);
    if (!badSumHigh.ok) {
      expect(badSumHigh.message).toContain('series[0].values');
      expect(badSumHigh.message).toContain('1.030');
    }

    // 类别数越界（<2 或 >8）
    expect(
      validatePrincipleTemplateProps('principle_distribution_compare', {
        title: '单类',
        categories: ['A'],
        series: [{ label: '分布', values: [1] }],
      }).ok,
    ).toBe(false);
    expect(
      validatePrincipleTemplateProps('principle_distribution_compare', {
        title: '超 8 类',
        categories: Array.from({ length: 9 }, (_, i) => `C${i}`),
        series: [{ label: '分布', values: Array.from({ length: 9 }, () => 1 / 9) }],
      }).ok,
    ).toBe(false);

    // 单条分布开启 residual.show 必须拒绝
    const badResidual = validatePrincipleTemplateProps('principle_distribution_compare', {
      title: '单分布残差',
      categories: ['A', 'B'],
      series: [{ label: '仅一条', values: [0.4, 0.6] }],
      residual: { label: '残差', show: true },
    });
    expect(badResidual.ok).toBe(false);
    if (!badResidual.ok) {
      expect(badResidual.message).toContain('residual');
      expect(badResidual.message).toContain('2');
    }

    // highlight.category 不在 categories 中
    const badHighlight = validatePrincipleTemplateProps('principle_distribution_compare', {
      ...valid,
      highlight: { category: '雾' },
    });
    expect(badHighlight.ok).toBe(false);
    if (!badHighlight.ok) {
      expect(badHighlight.message).toContain('highlight.category');
      expect(badHighlight.message).toContain('雾');
    }

    // propose_scene_template 工具校验透传中文报错
    const toolSchema = VideoToolSchemas.propose_scene_template.input;
    const toolFail = toolSchema.safeParse({
      summary: '坏概率和',
      templateId: 'principle_distribution_compare',
      startTick: 0,
      props: {
        title: '错误分布',
        categories: ['晴', '阴'],
        series: [{ label: 'p', values: [0.2, 0.2] }],
      },
    });
    expect(toolFail.success).toBe(false);
    if (!toolFail.success) {
      expect(toolFail.error.issues.map((i) => i.message).join('；')).toContain('0.02');
    }

    expect(
      toolSchema.safeParse({
        summary: '合法分布对比',
        templateId: 'principle_distribution_compare',
        startTick: 0,
        props: valid,
      }).success,
    ).toBe(true);
  });
});
