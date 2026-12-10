import { describe, expect, it } from 'vitest';
import {
  isPrincipleTemplateId,
  PRINCIPLE_TEMPLATE_PROP_SCHEMAS,
  PrincipleBeatsSchema,
  PrincipleFormulaStagePropsSchema,
  PrincipleTokenStreamPropsSchema,
  SCENE_TEMPLATE_CATALOG,
  validatePrincipleTemplateProps,
  VideoToolSchemas,
} from '../src/index.js';

describe('原理模板目录分组与严格参数契约', () => {
  it('SCENE_TEMPLATE_CATALOG 正确标注 stage 与 principle 分组', () => {
    const stages = SCENE_TEMPLATE_CATALOG.filter((item) => item.category === 'stage');
    const principles = SCENE_TEMPLATE_CATALOG.filter((item) => item.category === 'principle');
    expect(stages.length).toBeGreaterThanOrEqual(7);
    expect(principles.map((item) => item.id)).toEqual([
      'principle_token_stream',
      'principle_formula_stage',
      'principle_matrix_grid',
      'principle_distribution_compare',
      'principle_param_sweep',
      'principle_timeline_bars',
    ]);
    for (const item of principles) {
      expect(isPrincipleTemplateId(item.id)).toBe(true);
      expect(PRINCIPLE_TEMPLATE_PROP_SCHEMAS[item.id]).toBeDefined();
    }
    for (const item of stages) {
      expect(isPrincipleTemplateId(item.id)).toBe(false);
    }
  });

  it('PrincipleBeatsSchema 从包根稳定导出且所有原理模板共用同一节拍错误文案', () => {
    expect(PrincipleBeatsSchema.parse([0, 0.5, 0.5, 2.0])).toEqual([0, 0.5, 0.5, 2.0]);
    const nonMono = PrincipleBeatsSchema.safeParse([0.5, 2.0, 1.2]);
    expect(nonMono.success).toBe(false);
    if (!nonMono.success) {
      expect(nonMono.error.issues[0]?.message).toContain(
        '第 3 个节拍时间（1.2s）不能早于前一个节拍（2s），节拍必须单调不减',
      );
    }
    const tooMany = PrincipleBeatsSchema.safeParse(Array.from({ length: 33 }, (_, i) => i));
    expect(tooMany.success).toBe(false);
    if (!tooMany.success) {
      expect(tooMany.error.issues[0]?.message).toBe('节拍数量最多允许 32 个');
    }

    // 所有 6 套原理模板均引用同一份 PrincipleBeatsSchema，报错路径与文案保持一致
    const samples: Record<keyof typeof PRINCIPLE_TEMPLATE_PROP_SCHEMAS, Record<string, unknown>> = {
      principle_token_stream: {
        title: 't',
        producer: 'p',
        tokens: [{ text: 'a', state: 'draft' }],
        beats: [2, 1],
      },
      principle_formula_stage: {
        title: 't',
        terms: [{ text: 'x' }],
        beats: [2, 1],
      },
      principle_matrix_grid: {
        title: 't',
        rows: ['r0'],
        cols: ['c0'],
        cells: ['1'],
        beats: [2, 1],
      },
      principle_distribution_compare: {
        title: 't',
        categories: ['A', 'B'],
        series: [{ label: 'p', values: [0.5, 0.5] }],
        beats: [2, 1],
      },
      principle_param_sweep: {
        title: 't',
        xAxis: { label: 'x', min: 0, max: 1 },
        yAxis: { label: 'y' },
        series: [
          {
            label: 's',
            points: [
              [0, 0],
              [1, 1],
            ],
          },
        ],
        beats: [2, 1],
      },
      principle_timeline_bars: {
        title: 't',
        lanes: [{ label: 'L', segments: [{ start: 0, end: 1, kind: 'compute' }] }],
        beats: [2, 1],
      },
    };
    for (const [id, payload] of Object.entries(samples) as [
      keyof typeof PRINCIPLE_TEMPLATE_PROP_SCHEMAS,
      Record<string, unknown>,
    ][]) {
      const res = validatePrincipleTemplateProps(id, payload);
      expect(res.ok, `${id} should reject non-monotonic beats`).toBe(false);
      if (!res.ok) {
        expect(res.message).toContain(
          'beats[1]：第 2 个节拍时间（1s）不能早于前一个节拍（2s），节拍必须单调不减',
        );
      }
    }
  });

  it('principle_token_stream 接受合法参数并拒绝缺字段、类型错误、超过 12 个 token 与非单调 beats', () => {
    const valid = {
      title: '草稿生成与大模型验收',
      context: '今天多云，',
      producer: '草稿模型',
      verifier: '大模型',
      tokens: [
        { text: '明天', state: 'accepted', note: '通过' },
        { text: '转', state: 'accepted' },
        { text: '晴', state: 'rejected', note: '被拒' },
        { text: '阴', state: 'resampled', note: '补采' },
      ],
      beats: [0.5, 1.2, 2.0, 2.8, 3.6, 4.8],
    };
    expect(PrincipleTokenStreamPropsSchema.parse(valid)).toEqual(valid);
    expect(validatePrincipleTemplateProps('principle_token_stream', valid)).toEqual({
      ok: true,
      data: valid,
    });

    // 缺必填字段
    const missing = validatePrincipleTemplateProps('principle_token_stream', {
      title: '缺少必填项',
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.message).toContain('tokens');
      expect(missing.message).toContain('producer');
      expect(missing.message).toMatch(/[\u4e00-\u9fff]/);
    }

    // 类型错误与非法状态枚举
    const badType = validatePrincipleTemplateProps('principle_token_stream', {
      ...valid,
      tokens: [{ text: '明天', state: 'unknown' }],
    });
    expect(badType.ok).toBe(false);
    if (!badType.ok) {
      expect(badType.message).toContain('tokens[0].state');
      expect(badType.message).toContain('draft');
    }

    // tokens 超过 12 个
    const tooMany = validatePrincipleTemplateProps('principle_token_stream', {
      ...valid,
      tokens: Array.from({ length: 13 }, (_, i) => ({ text: `词${i}`, state: 'draft' })),
    });
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) {
      expect(tooMany.message).toContain('tokens');
      expect(tooMany.message).toContain('12');
    }

    // beats 非单调递减
    const nonMonotonic = validatePrincipleTemplateProps('principle_token_stream', {
      ...valid,
      beats: [0.5, 2.0, 1.5, 3.0],
    });
    expect(nonMonotonic.ok).toBe(false);
    if (!nonMonotonic.ok) {
      expect(nonMonotonic.message).toContain('beats[2]');
      expect(nonMonotonic.message).toContain('单调不减');
    }

    // beats 包含负数或非数字
    const negativeBeat = validatePrincipleTemplateProps('principle_token_stream', {
      ...valid,
      beats: [-0.2, 1.0],
    });
    expect(negativeBeat.ok).toBe(false);
    if (!negativeBeat.ok) {
      expect(negativeBeat.message).toContain('beats[0]');
      expect(negativeBeat.message).toContain('0');
    }
  });

  it('principle_formula_stage 接受合法参数并拒绝缺字段、超限项数与非单调 beats', () => {
    const valid = {
      title: '投机解码接受概率',
      lhs: 'P_{acc}(x) =',
      terms: [
        { text: 'min(1,', tone: 'neutral' },
        { text: 'p(x)', note: '大模型概率', tone: 'positive' },
        { text: '÷ q(x))', note: '草稿模型概率', tone: 'accent' },
      ],
      result: 'P_{acc} = 50%',
      beats: [0.2, 1.0, 2.0, 3.0, 4.0, 5.2],
    };
    expect(PrincipleFormulaStagePropsSchema.parse(valid)).toEqual(valid);

    // 缺少 terms
    const missingTerms = validatePrincipleTemplateProps('principle_formula_stage', {
      title: '空公式',
    });
    expect(missingTerms.ok).toBe(false);
    if (!missingTerms.ok) {
      expect(missingTerms.message).toContain('terms');
      expect(missingTerms.message).toMatch(/[\u4e00-\u9fff]/);
    }

    // terms 超过 8 项
    const tooManyTerms = validatePrincipleTemplateProps('principle_formula_stage', {
      ...valid,
      terms: Array.from({ length: 9 }, (_, i) => ({ text: `x_${i}` })),
    });
    expect(tooManyTerms.ok).toBe(false);
    if (!tooManyTerms.ok) {
      expect(tooManyTerms.message).toContain('terms');
      expect(tooManyTerms.message).toContain('8');
    }

    // 非法 tone
    const badTone = validatePrincipleTemplateProps('principle_formula_stage', {
      ...valid,
      terms: [{ text: 'x^2', tone: 'rainbow' }],
    });
    expect(badTone.ok).toBe(false);
    if (!badTone.ok) {
      expect(badTone.message).toContain('terms[0].tone');
    }

    // 非单调 beats
    const badBeats = validatePrincipleTemplateProps('principle_formula_stage', {
      ...valid,
      beats: [1.0, 3.0, 2.5],
    });
    expect(badBeats.ok).toBe(false);
    if (!badBeats.ok) {
      expect(badBeats.message).toContain('beats[2]');
      expect(badBeats.message).toContain('单调不减');
    }
  });

  it('propose_scene_template 输入 Schema 对原理模板严格校验 props，舞台模板行为不变', () => {
    const schema = VideoToolSchemas.propose_scene_template.input;
    // 舞台模板仍允许省略 props 或自由传 JSON props
    expect(
      schema.safeParse({
        summary: '插入舞台',
        templateId: 'canvas_chapter_title',
        startTick: 0,
        props: { title: '片头', customAny: 123 },
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        summary: '插入默认舞台',
        templateId: 'three_hero_stage',
        startTick: 0,
      }).success,
    ).toBe(true);

    // 原理模板缺 props 或字段错误时被拒绝并返回中文字段报错
    const badMissing = schema.safeParse({
      summary: '插入原理模板',
      templateId: 'principle_token_stream',
      startTick: 0,
    });
    expect(badMissing.success).toBe(false);
    if (!badMissing.success) {
      const joined = badMissing.error.issues.map((i) => i.message).join('；');
      expect(joined).toContain('title');
      expect(joined).toContain('tokens');
      expect(joined).toContain('producer');
    }

    const badBeats = schema.safeParse({
      summary: '非单调节拍',
      templateId: 'principle_formula_stage',
      startTick: 0,
      props: {
        title: '公式',
        terms: [{ text: 'x^2' }],
        beats: [2.0, 1.0],
      },
    });
    expect(badBeats.success).toBe(false);
    if (!badBeats.success) {
      const joined = badBeats.error.issues.map((i) => i.message).join('；');
      expect(joined).toContain('单调不减');
    }

    // 合法原理模板通过
    expect(
      schema.safeParse({
        summary: '插入公式舞台',
        templateId: 'principle_formula_stage',
        startTick: 0,
        props: {
          title: '公式',
          terms: [{ text: 'α^{k+1}', note: '第 k+1 步接受率', tone: 'accent' }],
          beats: [0.3, 1.2],
        },
      }).success,
    ).toBe(true);
  });
});
