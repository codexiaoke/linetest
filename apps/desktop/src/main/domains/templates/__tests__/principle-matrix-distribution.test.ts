import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  SceneBranches,
  type PrincipleDistributionCompareProps,
  type PrincipleMatrixGridProps,
} from '@linetest/contracts';
import { JobQueue } from '../../../infra/job-queue.js';
import { coreDomain } from '../../../infra/ports.js';
import {
  computeNormalizedResidual,
  distributionCompareStepCount,
  extractDistributionSymbol,
  resolveDistributionSymbols,
} from '../principle/principle-template-distribution-compare.js';
import {
  matrixGridStepCount,
  normalizeMatrixCells,
} from '../principle/principle-template-matrix-grid.js';
import { buildSceneTemplate } from '../stage/scene-templates.js';
import { SessionLog } from '../../work/storage/session-log.js';
import { videoTool } from '../../../agent/video-tools/video-tools.js';
import { WorkEditor } from '../../work/editor/work-editor.js';
import { WorkRepository } from '../../work/storage/work-repository.js';
import { DARK_THEME, LIGHT_THEME, renderCompiledPrincipleFrame } from './principle-test-harness.js';

describe('P2 原理模板：矩阵/掩码网格与分布对比残差', () => {
  it('矩阵单元格解析与正残差归一化计算严格确定且无 NaN', () => {
    const normalized = normalizeMatrixCells({
      rows: ['R0', 'R1'],
      cols: ['C0', 'C1', 'C2'],
      cells: ['1 x v', 'r * .'],
    });
    expect(normalized).toEqual([
      [{ state: 'active' }, { state: 'masked' }, { state: 'accepted' }],
      [{ state: 'rejected' }, { state: 'highlight' }, { state: 'empty' }],
    ]);

    const res = computeNormalizedResidual([0.3, 0.7], [0.6, 0.4]);
    expect(res.rawDiff[0]).toBeCloseTo(-0.3, 6);
    expect(res.rawDiff[1]).toBeCloseTo(0.3, 6);
    expect(res.positive).toEqual([0, expect.closeTo(0.3, 6)]);
    expect(res.normalized).toEqual([0, 1]);
    expect(res.percentIntegers).toEqual([0, 100]);

    const multi = computeNormalizedResidual([0.1, 0.5, 0.4], [0.5, 0.3, 0.2]);
    expect(multi.percentIntegers).toEqual([0, 50, 50]);

    const zero = computeNormalizedResidual([0.4, 0.6], [0.4, 0.6]);
    expect(zero.positiveSum).toBe(0);
    expect(zero.normalized).toEqual([0, 0]);
    expect(zero.percentIntegers).toEqual([0, 0]);
  });

  it('两个模板在明暗主题与横竖屏下同帧重复渲染和乱序抽帧逐指令一致', () => {
    const matrixProps: PrincipleMatrixGridProps = {
      title: '因果掩码演示',
      rowLabel: '验哪格',
      colLabel: '前文',
      rows: ['明天', '转', '晴', '。'],
      cols: ['原文', '明天', '转', '晴'],
      cells: ['1 x x x', '1 1 x x', '1 1 1 x', '1 1 1 1'],
      regions: [
        { rowStart: 1, rowEnd: 1, colStart: 0, colEnd: 1, label: '验「转」', note: '看前两格' },
        { rowStart: 2, rowEnd: 2, colStart: 0, colEnd: 2, label: '验「晴」', note: '看前三格' },
      ],
      steps: 'region',
      beats: [0.5, 2.8],
    };

    const distStackedProps: PrincipleDistributionCompareProps = {
      title: '堆叠分布与残差',
      categories: ['晴', '阴', '雨'],
      series: [
        { label: '目标 p(x)', values: [0.3, 0.5, 0.2] },
        { label: '草稿 q(x)', values: [0.6, 0.2, 0.2] },
      ],
      mode: 'stacked',
      residual: { label: '正残差重采样', show: true },
      highlight: { category: '晴', note: '草稿高估 2 倍' },
      beats: [0.4, 1.4, 2.4, 3.4, 4.6],
    };

    const distBarsProps: PrincipleDistributionCompareProps = {
      ...distStackedProps,
      title: '柱状分布与残差',
      mode: 'bars',
    };

    const frames = [0, 18, 54, 96, 138, 179];
    const scrambled = [179, 54, 138, 0, 96, 18];

    for (const [id, props] of [
      ['principle_matrix_grid', matrixProps],
      ['principle_distribution_compare', distStackedProps],
      ['principle_distribution_compare', distBarsProps],
    ] as const) {
      for (const vp of [
        { width: 1920, height: 1080 },
        { width: 1080, height: 1920 },
      ]) {
        for (const theme of [DARK_THEME, LIGHT_THEME]) {
          const sequential = new Map<number, string>();
          for (const f of frames) {
            const first = renderCompiledPrincipleFrame(id, props, {
              ...vp,
              localFrame: f,
              totalFrames: 180,
              theme,
            });
            const second = renderCompiledPrincipleFrame(id, props, {
              ...vp,
              localFrame: f,
              totalFrames: 180,
              theme,
            });
            expect(first.trace).toBe(second.trace);
            sequential.set(f, first.trace);
          }
          for (const f of scrambled) {
            const jumped = renderCompiledPrincipleFrame(id, props, {
              ...vp,
              localFrame: f,
              totalFrames: 180,
              theme,
            });
            expect(jumped.trace).toBe(sequential.get(f));
          }
        }
      }
    }
  });

  it('节拍驱动严格不剧透：未到对应 beat 时后续分区、注释与残差结论不出现', () => {
    const matrixProps: PrincipleMatrixGridProps = {
      title: '分步掩码验证',
      rows: ['行一', '行二'],
      cols: ['列一', '列二'],
      cells: [
        [{ state: 'active', text: '甲' }, 'masked'],
        ['active', { state: 'highlight', text: '乙' }],
      ],
      regions: [
        { rowStart: 0, rowEnd: 0, colStart: 0, colEnd: 0, label: '首区标题', note: '首区注释' },
        { rowStart: 1, rowEnd: 1, colStart: 0, colEnd: 1, label: '末区标题', note: '末区注释' },
      ],
      steps: 'region',
      beats: [1.0, 3.0],
    };
    expect(matrixGridStepCount(matrixProps)).toBe(2);

    const mEarly = renderCompiledPrincipleFrame('principle_matrix_grid', matrixProps, {
      width: 1920,
      height: 1080,
      localFrame: 12,
      totalFrames: 150,
    });
    expect(mEarly.texts).not.toContain('首区标题');
    expect(mEarly.texts).not.toContain('末区标题');
    expect(mEarly.texts).not.toContain('甲');

    const mMid = renderCompiledPrincipleFrame('principle_matrix_grid', matrixProps, {
      width: 1920,
      height: 1080,
      localFrame: 54,
      totalFrames: 150,
    });
    expect(mMid.texts).toContain('首区标题');
    expect(mMid.texts).not.toContain('末区标题');

    const mEnd = renderCompiledPrincipleFrame('principle_matrix_grid', matrixProps, {
      width: 1920,
      height: 1080,
      localFrame: 114,
      totalFrames: 150,
    });
    expect(mEnd.texts).toContain('末区标题');

    const distProps: PrincipleDistributionCompareProps = {
      title: '残差阶段节拍验证',
      categories: ['晴', '阴'],
      series: [
        { label: '目标 p', values: [0.3, 0.7] },
        { label: '草稿 q', values: [0.6, 0.4] },
      ],
      mode: 'bars',
      residual: { label: '正残差重采样', show: true },
      highlight: { category: '晴', note: '高光说明文字' },
      beats: [1.0, 2.0, 3.0, 4.0, 5.0],
    };
    expect(distributionCompareStepCount(distProps)).toBe(5);

    const d0 = renderCompiledPrincipleFrame('principle_distribution_compare', distProps, {
      width: 1920,
      height: 1080,
      localFrame: 15,
      totalFrames: 210,
    });
    expect(d0.texts).not.toContain('30%');
    expect(d0.texts).not.toContain('60%');
    expect(d0.texts).not.toContain('高光说明文字');

    const d1 = renderCompiledPrincipleFrame('principle_distribution_compare', distProps, {
      width: 1920,
      height: 1080,
      localFrame: 45,
      totalFrames: 210,
    });
    expect(d1.texts).toContain('30%');
    expect(d1.texts).not.toContain('60%');
    expect(d1.texts).not.toContain('高光说明文字');
    expect(d1.texts).not.toContain('+30%');

    const d3 = renderCompiledPrincipleFrame('principle_distribution_compare', distProps, {
      width: 1920,
      height: 1080,
      localFrame: 105,
      totalFrames: 210,
    });
    expect(d3.texts).toContain('60%');
    expect(d3.texts.some((s) => s.includes('高光说明文字'))).toBe(true);
    expect(d3.texts).not.toContain('+30%');

    const d4 = renderCompiledPrincipleFrame('principle_distribution_compare', distProps, {
      width: 1920,
      height: 1080,
      localFrame: 135,
      totalFrames: 210,
    });
    expect(d4.texts).toContain('−30%');
    expect(d4.texts).toContain('+30%');

    const d5 = renderCompiledPrincipleFrame('principle_distribution_compare', distProps, {
      width: 1920,
      height: 1080,
      localFrame: 186,
      totalFrames: 210,
    });
    expect(d5.texts.some((s) => s.includes('归一化总和 = 100%'))).toBe(true);
  });

  it('propose_scene(template) 工具对两个新模板严格校验并在合法时产出待审修改卡', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lt-principle-p2-tool-'));
    const work = coreDomain.create('P2 原理模板工具测试', '16:9');
    const repo = WorkRepository.create(dir, work);
    const queue = new JobQueue();
    const editor = new WorkEditor(repo, new SessionLog(repo.index, () => {}), coreDomain, () => {});
    const inspector = {
      inspect: vi.fn(),
      smokeRenderSurface: vi.fn(async () => undefined),
    };
    const call = (input: object) =>
      videoTool({
        editor,
        queue,
        frames: inspector,
        name: 'propose_scene',
        input: { kind: 'template', ...input },
        request: new AbortController().signal,
      });

    try {
      await expect(
        call({
          summary: '矩阵维度错误',
          templateId: 'principle_matrix_grid',
          startTick: 0,
          props: {
            title: '维度错误',
            rows: ['R0', 'R1'],
            cols: ['C0', 'C1'],
            cells: ['1 0'],
          },
        }),
      ).rejects.toThrow(/原理模板 principle_matrix_grid 参数校验失败.*cells/);

      await expect(
        call({
          summary: '分布概率和越界',
          templateId: 'principle_distribution_compare',
          startTick: 0,
          props: {
            title: '概率和越界',
            categories: ['A', 'B'],
            series: [{ label: 'p', values: [0.3, 0.3] }],
          },
        }),
      ).rejects.toThrow(/原理模板 principle_distribution_compare 参数校验失败.*0\.02/);

      expect(inspector.smokeRenderSurface).not.toHaveBeenCalled();

      const okMatrix = SceneBranches.template.output.parse(
        await call({
          summary: '插入矩阵掩码模板',
          templateId: 'principle_matrix_grid',
          startTick: 0,
          props: {
            title: '注意力因果掩码',
            rows: ['T1', 'T2', 'T3'],
            cols: ['T1', 'T2', 'T3'],
            cells: ['1 x x', '1 1 x', '1 1 1'],
            beats: [0.4, 1.4, 2.4],
          },
        }),
      );
      expect(okMatrix.card.status).toBe('pending');
      expect(okMatrix.stagingPath).toMatch(/^scenes\/\.staging\/principle_matrix_grid-/);

      const okDist = SceneBranches.template.output.parse(
        await call({
          summary: '插入分布对比模板',
          templateId: 'principle_distribution_compare',
          startTick: 360000,
          props: {
            title: '目标与草稿分布',
            categories: ['晴', '阴'],
            series: [
              { label: '大模型 p', values: [0.3, 0.7] },
              { label: '草稿 q', values: [0.6, 0.4] },
            ],
            residual: { label: '正残差', show: true },
            beats: [0.3, 1.1, 2.1, 3.2],
          },
        }),
      );
      expect(okDist.card.status).toBe('pending');
      expect(okDist.stagingPath).toMatch(/^scenes\/\.staging\/principle_distribution_compare-/);
      expect(inspector.smokeRenderSurface).toHaveBeenCalledTimes(2);

      expect(buildSceneTemplate('principle_matrix_grid').meta.category).toBe('principle');
      expect(buildSceneTemplate('principle_distribution_compare').meta.category).toBe('principle');
    } finally {
      queue.close();
      repo.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('matrix_grid 分区步进模式不重复渲染分区进度徽章（仅保留顶栏状态胶囊）', () => {
    const props: PrincipleMatrixGridProps = {
      title: '因果掩码去重检验',
      rows: ['R0', 'R1'],
      cols: ['C0', 'C1'],
      cells: ['1 x', '1 1'],
      regions: [
        { rowStart: 0, rowEnd: 0, colStart: 0, colEnd: 0, label: '首区', note: '说明一' },
        { rowStart: 1, rowEnd: 1, colStart: 0, colEnd: 1, label: '次区', note: '说明二' },
      ],
      steps: 'region',
      beats: [0.3, 1.5],
    };
    const frame = renderCompiledPrincipleFrame('principle_matrix_grid', props, {
      width: 1920,
      height: 1080,
      localFrame: 60,
      totalFrames: 120,
    });
    expect(frame.texts.filter((t) => /分区\s*2\s*\/\s*2/.test(t))).toHaveLength(1);
    expect(frame.texts.some((t) => t.includes('当前分区'))).toBe(false);
  });

  it('distribution_compare 残差面板自动从 series label 派生符号并支持 formulaLabel/footerNote 覆盖', () => {
    expect(extractDistributionSymbol('目标模型 p(x)')).toBe('p');
    expect(extractDistributionSymbol('草稿 q')).toBe('q');
    expect(extractDistributionSymbol('基准分布')).toBe('基准分布');
    expect(resolveDistributionSymbols('目标 p(x)', '草稿 q(x)')).toEqual(['p', 'q']);
    expect(resolveDistributionSymbols('模型 A 分布', '模型 A 基准')).toEqual([
      '模型 A 分布',
      '模型 A 基准',
    ]);

    const derivedProps: PrincipleDistributionCompareProps = {
      title: '符号自动派生检验',
      categories: ['晴', '阴'],
      series: [
        { label: '大模型 p(x)', values: [0.3, 0.7] },
        { label: '草稿模型 q(x)', values: [0.6, 0.4] },
      ],
      residual: { label: '正残差重采样', show: true },
      beats: [0.2, 0.6, 1.0, 2.2],
    };
    const derivedDiffFrame = renderCompiledPrincipleFrame(
      'principle_distribution_compare',
      derivedProps,
      { width: 1920, height: 1080, localFrame: 42, totalFrames: 120 },
    );
    expect(derivedDiffFrame.texts).toContain('计算差值 p − q');
    expect(derivedDiffFrame.texts.some((t) => t.includes('只保留 p > q 的正差额'))).toBe(true);
    expect(derivedDiffFrame.texts.some((t) => t.includes('a − b') || t.includes('a > b'))).toBe(
      false,
    );

    const derivedNormFrame = renderCompiledPrincipleFrame(
      'principle_distribution_compare',
      derivedProps,
      { width: 1920, height: 1080, localFrame: 96, totalFrames: 120 },
    );
    expect(derivedNormFrame.texts).toContain('norm(max(0, p − q))');
    expect(derivedNormFrame.texts.some((t) => t.includes('a − b') || t.includes('a > b'))).toBe(
      false,
    );

    const fallbackProps: PrincipleDistributionCompareProps = {
      title: '标签回退检验',
      categories: ['晴', '阴'],
      series: [
        { label: '目标分布', values: [0.3, 0.7] },
        { label: '草稿分布', values: [0.6, 0.4] },
      ],
      residual: { label: '正残差', show: true },
      beats: [0.2, 0.6, 1.0, 2.2],
    };
    const fallbackDiffFrame = renderCompiledPrincipleFrame(
      'principle_distribution_compare',
      fallbackProps,
      { width: 1920, height: 1080, localFrame: 42, totalFrames: 120 },
    );
    expect(fallbackDiffFrame.texts).toContain('计算差值 目标分布 − 草稿分布');
    expect(fallbackDiffFrame.texts.some((t) => t.includes('只保留 目标分布 > 草稿分布'))).toBe(
      true,
    );
    const fallbackNormFrame = renderCompiledPrincipleFrame(
      'principle_distribution_compare',
      fallbackProps,
      { width: 1920, height: 1080, localFrame: 96, totalFrames: 120 },
    );
    expect(fallbackNormFrame.texts).toContain('norm(max(0, 目标分布 − 草稿分布))');

    const overrideProps: PrincipleDistributionCompareProps = {
      ...derivedProps,
      residual: {
        label: '重采样分布',
        show: true,
        formulaLabel: 'p′(x) = [p(x) − q(x)]₊ / Z',
        footerNote: '被拒三成概率按正残差补给「阴」',
      },
    };
    const overrideFrame = renderCompiledPrincipleFrame(
      'principle_distribution_compare',
      overrideProps,
      { width: 1920, height: 1080, localFrame: 90, totalFrames: 120 },
    );
    expect(overrideFrame.texts).toContain('p′(x) = [p(x) − q(x)]₊ / Z');
    expect(overrideFrame.texts.some((t) => t.includes('被拒三成概率按正残差补给「阴」'))).toBe(
      true,
    );
  });
});
