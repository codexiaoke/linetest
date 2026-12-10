import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  compileCustomSceneModule,
  computeSubtitleOccupiedBounds,
  createDeterministicRng,
  MOTION_TOOLKIT,
} from '@linetest/scene-runtime';
import {
  VideoToolSchemas,
  type PrincipleDistributionCompareProps,
  type PrincipleMatrixGridProps,
  type WorkVisualTheme,
} from '@linetest/contracts';
import { transpileCustomSceneSource } from '../custom-scene-compiler.js';
import { JobQueue } from '../job-queue.js';
import { coreDomain } from '../ports.js';
import { PRINCIPLE_SUBTITLE_GAP_PX } from '../principle-template-base.js';
import {
  computeDistributionCompareLayout,
  computeNormalizedResidual,
  distributionCompareStepCount,
  extractDistributionSymbol,
  resolveDistributionSymbols,
} from '../principle-template-distribution-compare.js';
import {
  computeMatrixGridLayout,
  matrixGridStepCount,
  normalizeMatrixCells,
} from '../principle-template-matrix-grid.js';
import { buildPrincipleTemplate, type PrincipleRect } from '../principle-templates.js';
import { buildSceneTemplate } from '../scene-templates.js';
import { SessionLog } from '../session-log.js';
import { videoTool } from '../video-tools.js';
import { WorkEditor } from '../work-editor.js';
import { WorkRepository } from '../work-repository.js';

interface MockDrawOp {
  readonly op: string;
  readonly args: readonly unknown[];
  readonly state?: Record<string, unknown>;
}

/** 轻量确定性 Mock Canvas 2D 上下文，记录绘制序列与绘制文本用于校验帧确定性与节拍不剧透。 */
function createRecordingCanvas2D() {
  const ops: MockDrawOp[] = [];
  const texts: string[] = [];
  const state = {
    fillStyle: '#000000' as unknown,
    strokeStyle: '#000000' as unknown,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    font: '10px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
  };
  const stack: (typeof state)[] = [];
  const snap = () => ({
    fillStyle: typeof state.fillStyle === 'string' ? state.fillStyle : '[gradient]',
    strokeStyle: typeof state.strokeStyle === 'string' ? state.strokeStyle : '[gradient]',
    lineWidth: Number(state.lineWidth.toFixed(3)),
    globalAlpha: Number(state.globalAlpha.toFixed(4)),
    font: state.font,
    textAlign: state.textAlign,
  });
  const round = (v: number) => Math.round(v * 100) / 100;

  const ctx2d = {
    get fillStyle() {
      return state.fillStyle;
    },
    set fillStyle(v) {
      state.fillStyle = v;
    },
    get strokeStyle() {
      return state.strokeStyle;
    },
    set strokeStyle(v) {
      state.strokeStyle = v;
    },
    get lineWidth() {
      return state.lineWidth;
    },
    set lineWidth(v) {
      state.lineWidth = v;
    },
    get lineCap() {
      return state.lineCap;
    },
    set lineCap(v) {
      state.lineCap = v;
    },
    get lineJoin() {
      return state.lineJoin;
    },
    set lineJoin(v) {
      state.lineJoin = v;
    },
    get globalAlpha() {
      return state.globalAlpha;
    },
    set globalAlpha(v) {
      state.globalAlpha = v;
    },
    get font() {
      return state.font;
    },
    set font(v) {
      state.font = v;
    },
    get textAlign() {
      return state.textAlign;
    },
    set textAlign(v) {
      state.textAlign = v;
    },
    get textBaseline() {
      return state.textBaseline;
    },
    set textBaseline(v) {
      state.textBaseline = v;
    },
    save() {
      stack.push({ ...state });
      ops.push({ op: 'save', args: [] });
    },
    restore() {
      const prev = stack.pop();
      if (prev) Object.assign(state, prev);
      ops.push({ op: 'restore', args: [] });
    },
    beginPath() {
      ops.push({ op: 'beginPath', args: [] });
    },
    closePath() {
      ops.push({ op: 'closePath', args: [] });
    },
    moveTo(x: number, y: number) {
      ops.push({ op: 'moveTo', args: [round(x), round(y)] });
    },
    lineTo(x: number, y: number) {
      ops.push({ op: 'lineTo', args: [round(x), round(y)] });
    },
    arc(x: number, y: number, r: number, a0: number, a1: number) {
      ops.push({ op: 'arc', args: [round(x), round(y), round(r), round(a0), round(a1)] });
    },
    roundRect(x: number, y: number, w: number, h: number, r: number) {
      ops.push({ op: 'roundRect', args: [round(x), round(y), round(w), round(h), round(r)] });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      ops.push({ op: 'fillRect', args: [round(x), round(y), round(w), round(h)], state: snap() });
    },
    clearRect(x: number, y: number, w: number, h: number) {
      ops.push({ op: 'clearRect', args: [round(x), round(y), round(w), round(h)] });
    },
    fill() {
      ops.push({ op: 'fill', args: [], state: snap() });
    },
    stroke() {
      ops.push({ op: 'stroke', args: [], state: snap() });
    },
    setLineDash(dash: number[]) {
      ops.push({ op: 'setLineDash', args: [...dash] });
    },
    measureText(str: string) {
      const m = state.font.match(/(\d+(?:\.\d+)?)px/);
      const fs = m ? Number(m[1]) : 24;
      let width = 0;
      for (const ch of String(str)) {
        width += (ch.codePointAt(0) ?? 0) >= 0x2e80 ? fs : fs * 0.6;
      }
      return { width };
    },
    fillText(str: string, x: number, y: number, maxW?: number) {
      const s = String(str);
      texts.push(s);
      ops.push({
        op: 'fillText',
        args: [s, round(x), round(y), ...(maxW !== undefined ? [round(maxW)] : [])],
        state: snap(),
      });
    },
    createLinearGradient() {
      const stops: [number, string][] = [];
      return {
        addColorStop(offset: number, color: string) {
          stops.push([offset, color]);
        },
      };
    },
    createRadialGradient() {
      const stops: [number, string][] = [];
      return {
        addColorStop(offset: number, color: string) {
          stops.push([offset, color]);
        },
      };
    },
  };

  return { ctx2d, ops, texts };
}

const DARK_THEME: WorkVisualTheme = {
  background: '#0b101b',
  foreground: '#f8fafc',
  accent: '#38bdf8',
  fontFamily: 'sans-serif',
  presetId: 'cyber_dark',
  surfacePattern: 'dots',
  subtitleStyle: 'cinema',
};

const LIGHT_THEME: WorkVisualTheme = {
  background: '#f7f3ea',
  foreground: '#1c1917',
  accent: '#d97706',
  fontFamily: 'serif',
  presetId: 'draft_paper',
  surfacePattern: 'paper',
  subtitleStyle: 'cinema',
};

const compiledCache = new Map<
  string,
  {
    readonly mod: ReturnType<typeof compileCustomSceneModule>;
    readonly defaultProps: Readonly<Record<string, unknown>>;
  }
>();

function renderCompiledFrame(
  templateId: 'principle_matrix_grid' | 'principle_distribution_compare',
  props: Readonly<Record<string, unknown>>,
  opts: {
    width: number;
    height: number;
    localFrame: number;
    totalFrames: number;
    theme?: WorkVisualTheme;
  },
) {
  const cacheKey = `${templateId}:${JSON.stringify(props)}`;
  let entry = compiledCache.get(cacheKey);
  if (!entry) {
    const built = buildPrincipleTemplate(templateId, props);
    const transpiled = transpileCustomSceneSource(
      built.code,
      `scenes/${templateId}.ts`,
      'canvas2d',
    );
    entry = {
      mod: compileCustomSceneModule(transpiled, 'canvas2d'),
      defaultProps: built.defaultProps,
    };
    compiledCache.set(cacheKey, entry);
  }
  const recorder = createRecordingCanvas2D();
  const fps = { numerator: 30, denominator: 1 };
  const timeSec = (opts.localFrame * fps.denominator) / fps.numerator;
  const progress = opts.totalFrames > 1 ? opts.localFrame / (opts.totalFrames - 1) : 0;
  const theme = opts.theme ?? DARK_THEME;
  entry.mod.renderFrame({
    ctx2d: recorder.ctx2d,
    clear: (color?: string) => {
      recorder.ctx2d.clearRect(0, 0, opts.width, opts.height);
      if (color) {
        recorder.ctx2d.fillStyle = color;
        recorder.ctx2d.fillRect(0, 0, opts.width, opts.height);
      }
    },
    drawIcon: () => {},
    icons: [],
    frameIndex: opts.localFrame,
    localFrame: opts.localFrame,
    totalFrames: opts.totalFrames,
    progress,
    timeSec,
    width: opts.width,
    height: opts.height,
    fps,
    theme,
    props: entry.defaultProps,
    motion: MOTION_TOOLKIT,
    rand: createDeterministicRng(`test:${templateId}:${opts.localFrame}`),
    assets: {},
  });
  return {
    trace: JSON.stringify(recorder.ops),
    texts: recorder.texts,
  };
}

function assertInsideSafe(rect: PrincipleRect, safe: PrincipleRect, label: string) {
  expect(rect.x, `${label}.x`).toBeGreaterThanOrEqual(safe.x - 0.5);
  expect(rect.y, `${label}.y`).toBeGreaterThanOrEqual(safe.y - 0.5);
  expect(rect.x + rect.width, `${label}.right`).toBeLessThanOrEqual(safe.x + safe.width + 0.5);
  expect(rect.y + rect.height, `${label}.bottom`).toBeLessThanOrEqual(safe.y + safe.height + 0.5);
  expect(rect.width, `${label}.width`).toBeGreaterThan(0);
  expect(rect.height, `${label}.height`).toBeGreaterThan(0);
}

function assertNoOverlap(rects: readonly PrincipleRect[], label: string) {
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i];
      const b = rects[j];
      if (!a || !b) continue;
      const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      expect(overlapX > 0.5 && overlapY > 0.5, `${label}[${i}] vs [${j}]`).toBe(false);
    }
  }
}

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

    // 完全相同分布不得除零产生 NaN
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
            const first = renderCompiledFrame(id, props, {
              ...vp,
              localFrame: f,
              totalFrames: 180,
              theme,
            });
            const second = renderCompiledFrame(id, props, {
              ...vp,
              localFrame: f,
              totalFrames: 180,
              theme,
            });
            expect(first.trace).toBe(second.trace);
            sequential.set(f, first.trace);
          }
          for (const f of scrambled) {
            const jumped = renderCompiledFrame(id, props, {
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

    // t = 0.4s：首区未到，甲/首区/末区均不出现
    const mEarly = renderCompiledFrame('principle_matrix_grid', matrixProps, {
      width: 1920,
      height: 1080,
      localFrame: 12,
      totalFrames: 150,
    });
    expect(mEarly.texts).not.toContain('首区标题');
    expect(mEarly.texts).not.toContain('末区标题');
    expect(mEarly.texts).not.toContain('甲');

    // t = 1.8s：首区已出现，末区未到 beats[1]=3.0s
    const mMid = renderCompiledFrame('principle_matrix_grid', matrixProps, {
      width: 1920,
      height: 1080,
      localFrame: 54,
      totalFrames: 150,
    });
    expect(mMid.texts).toContain('首区标题');
    expect(mMid.texts).not.toContain('末区标题');

    // t = 3.8s：末区已出现
    const mEnd = renderCompiledFrame('principle_matrix_grid', matrixProps, {
      width: 1920,
      height: 1080,
      localFrame: 114,
      totalFrames: 150,
    });
    expect(mEnd.texts).toContain('末区标题');

    // 分布对比 + 残差节拍测试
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

    // t = 0.5s：所有数据均未揭示
    const d0 = renderCompiledFrame('principle_distribution_compare', distProps, {
      width: 1920,
      height: 1080,
      localFrame: 15,
      totalFrames: 210,
    });
    expect(d0.texts).not.toContain('30%');
    expect(d0.texts).not.toContain('60%');
    expect(d0.texts).not.toContain('高光说明文字');

    // t = 1.5s：仅 series[0]（30%, 70%）出现，series[1]（60%）与高光、残差均未出现
    const d1 = renderCompiledFrame('principle_distribution_compare', distProps, {
      width: 1920,
      height: 1080,
      localFrame: 45,
      totalFrames: 210,
    });
    expect(d1.texts).toContain('30%');
    expect(d1.texts).not.toContain('60%');
    expect(d1.texts).not.toContain('高光说明文字');
    expect(d1.texts).not.toContain('+30%');

    // t = 3.5s：两条分布和高光已出现，残差尚未到 beats[3]=4.0s
    const d3 = renderCompiledFrame('principle_distribution_compare', distProps, {
      width: 1920,
      height: 1080,
      localFrame: 105,
      totalFrames: 210,
    });
    expect(d3.texts).toContain('60%');
    expect(d3.texts.some((s) => s.includes('高光说明文字'))).toBe(true);
    expect(d3.texts).not.toContain('+30%');

    // t = 4.5s：进入差值阶段（−30% / +30%），尚未归一化到 100% 结论
    const d4 = renderCompiledFrame('principle_distribution_compare', distProps, {
      width: 1920,
      height: 1080,
      localFrame: 135,
      totalFrames: 210,
    });
    expect(d4.texts).toContain('−30%');
    expect(d4.texts).toContain('+30%');

    // t = 6.2s：完成归一化，出现 100% 与归一化总结
    const d5 = renderCompiledFrame('principle_distribution_compare', distProps, {
      width: 1920,
      height: 1080,
      localFrame: 186,
      totalFrames: 210,
    });
    expect(d5.texts.some((s) => s.includes('归一化总和 = 100%'))).toBe(true);
  });

  it('16:9 与 9:16 极限数据量布局安全区、正方格、无重叠、竖屏纵向铺满与 1080p 字号下限校验', () => {
    const viewports = [
      { width: 1920, height: 1080 },
      { width: 1280, height: 720 },
      { width: 1080, height: 1920 },
    ];

    const maxMatrixProps: PrincipleMatrixGridProps = {
      title: '十二乘十二极限矩阵与最密集标签压力测试',
      rowLabel: '行轴长名称测试',
      colLabel: '列轴长名称测试',
      rows: Array.from({ length: 12 }, (_, i) => `行标签长文本${i + 1}`),
      cols: Array.from({ length: 12 }, (_, i) => `列标签长文本${i + 1}`),
      cells: Array.from({ length: 12 }, (_, r) =>
        Array.from({ length: 12 }, (_, c) => (c <= r ? 'active' : 'masked')),
      ),
      regions: Array.from({ length: 8 }, (_, i) => ({
        rowStart: i,
        rowEnd: i,
        colStart: 0,
        colEnd: i,
        label: `第${i + 1}分区标题`,
        note: `第${i + 1}分区详细说明文字用于检查自动折行`,
      })),
      legend: {
        active: '可见状态',
        masked: '掩码遮挡',
        accepted: '验收通过',
        rejected: '验收拒绝',
        highlight: '重点聚焦',
        empty: '空白槽位',
      },
    };

    const smallMatrixProps: PrincipleMatrixGridProps = {
      title: '五乘五因果掩码',
      rowLabel: '预测',
      colLabel: '前文',
      rows: ['明天', '转', '晴', '。', '下一词'],
      cols: ['原文', '明天', '转', '晴', '。'],
      cells: ['1 x x x x', '1 1 x x x', '1 1 1 x x', '1 1 1 1 x', '1 1 1 1 1'],
    };

    for (const vp of viewports) {
      const subtitleTopPx = computeSubtitleOccupiedBounds({
        widthPx: vp.width,
        heightPx: vp.height,
        aspectRatio: vp.height > vp.width ? '9:16' : '16:9',
      }).topPx;
      const unit = Math.min(vp.width, vp.height) / 1080;
      const maxSafeBottom = subtitleTopPx - PRINCIPLE_SUBTITLE_GAP_PX * unit;
      for (const mp of [smallMatrixProps, maxMatrixProps]) {
        const lay = computeMatrixGridLayout(vp.width, vp.height, mp);
        expect(lay.grid.safe.y + lay.grid.safe.height).toBeLessThanOrEqual(maxSafeBottom + 0.5);
        assertInsideSafe(lay.header, lay.grid.safe, 'matrix.header');
        assertInsideSafe(lay.gridFrame, lay.grid.safe, 'matrix.gridFrame');
        if (lay.rowLabelBox) assertInsideSafe(lay.rowLabelBox, lay.grid.safe, 'matrix.rowLabel');
        if (lay.colLabelBox) assertInsideSafe(lay.colLabelBox, lay.grid.safe, 'matrix.colLabel');
        lay.rowTickBoxes.forEach((b, i) => assertInsideSafe(b, lay.grid.safe, `rowTick[${i}]`));
        lay.colTickBoxes.forEach((b, i) => assertInsideSafe(b, lay.grid.safe, `colTick[${i}]`));
        assertNoOverlap(lay.rowTickBoxes, 'matrix.rowTicks');
        assertNoOverlap(lay.colTickBoxes, 'matrix.colTicks');

        const flatCells: PrincipleRect[] = [];
        lay.cellBoxes.forEach((row, r) => {
          row.forEach((cell, c) => {
            expect(cell.width, `cell[${r}][${c}] square`).toBe(lay.cellSize);
            expect(cell.height, `cell[${r}][${c}] square`).toBe(lay.cellSize);
            assertInsideSafe(cell, lay.grid.safe, `cell[${r}][${c}]`);
            flatCells.push(cell);
          });
        });
        assertNoOverlap(flatCells, 'matrix.cells');
        lay.regionBoxes.forEach((b, i) => assertInsideSafe(b, lay.grid.safe, `region[${i}]`));
        assertInsideSafe(lay.infoPanelBox, lay.grid.safe, 'matrix.infoPanel');
        assertInsideSafe(lay.legendBox, lay.grid.safe, 'matrix.legend');

        // 1080p 短边基准字号下限断言（主 >= 40px，次 >= 28px，刻度 >= 24px）
        const unit = Math.min(vp.width, vp.height) / 1080;
        expect(lay.primaryFontPx).toBeGreaterThanOrEqual(Math.round(40 * unit));
        expect(lay.secondaryFontPx).toBeGreaterThanOrEqual(Math.round(28 * unit));
        expect(lay.axisFontPx).toBeGreaterThanOrEqual(Math.round(24 * unit));

        // 竖屏 9:16 纵向铺满 main 区域
        if (vp.height > vp.width) {
          const usedSpan = lay.infoPanelBox.y + lay.infoPanelBox.height - lay.grid.main.y;
          expect(usedSpan / lay.grid.main.height).toBeGreaterThanOrEqual(0.92);
        }
      }
    }

    // 分布对比极限压力测试：8 类别 + 极窄段（2%、3%）+ 残差 + 高光，bars 与 stacked 双模式
    const maxDistProps: PrincipleDistributionCompareProps = {
      title: '八类别极限概率分布对比与残差压力测试',
      categories: [
        '类别甲极长名',
        '类别乙极长名',
        '类别丙极长名',
        '类别丁极长名',
        '类别戊极长名',
        '类别己极长名',
        '类别庚极长名',
        '类别辛极长名',
      ],
      series: [
        { label: '目标模型完整分布 p(x)', values: [0.02, 0.03, 0.05, 0.05, 0.1, 0.15, 0.25, 0.35] },
        { label: '草稿模型提议分布 q(x)', values: [0.2, 0.15, 0.15, 0.1, 0.1, 0.1, 0.1, 0.1] },
      ],
      residual: { label: '正残差归一化重采样分布', show: true },
      highlight: {
        category: '类别辛极长名',
        note: '目标分布显著高于草稿分布，残差重采样占比最高',
      },
    };

    for (const vp of viewports) {
      const subtitleTopPx = computeSubtitleOccupiedBounds({
        widthPx: vp.width,
        heightPx: vp.height,
        aspectRatio: vp.height > vp.width ? '9:16' : '16:9',
      }).topPx;
      const unit = Math.min(vp.width, vp.height) / 1080;
      const maxSafeBottom = subtitleTopPx - PRINCIPLE_SUBTITLE_GAP_PX * unit;
      for (const mode of ['bars', 'stacked'] as const) {
        const lay = computeDistributionCompareLayout(vp.width, vp.height, {
          ...maxDistProps,
          mode,
        });
        expect(lay.grid.safe.y + lay.grid.safe.height).toBeLessThanOrEqual(maxSafeBottom + 0.5);
        assertInsideSafe(lay.header, lay.grid.safe, `dist(${mode}).header`);
        assertInsideSafe(lay.compareBox, lay.grid.safe, `dist(${mode}).compareBox`);
        if (lay.highlightBox)
          assertInsideSafe(lay.highlightBox, lay.grid.safe, `dist(${mode}).highlightBox`);
        if (lay.residualBox)
          assertInsideSafe(lay.residualBox, lay.grid.safe, `dist(${mode}).residualBox`);
        lay.residualRowBoxes.forEach((b, i) =>
          assertInsideSafe(b, lay.grid.safe, `dist(${mode}).residualRow[${i}]`),
        );

        const unit = Math.min(vp.width, vp.height) / 1080;
        expect(lay.primaryFontPx).toBeGreaterThanOrEqual(Math.round(40 * unit));
        expect(lay.secondaryFontPx).toBeGreaterThanOrEqual(Math.round(28 * unit));
        expect(lay.axisFontPx).toBeGreaterThanOrEqual(Math.round(24 * unit));

        if (mode === 'stacked') {
          for (let s = 0; s < lay.stackedRows.length; s++) {
            const row = lay.stackedRows[s] ?? [];
            const outsideLabels: PrincipleRect[] = [];
            for (const seg of row) {
              assertInsideSafe(seg.rect, lay.grid.safe, `stacked[${s}][${seg.categoryIndex}]`);
              assertInsideSafe(
                seg.labelBox,
                lay.grid.safe,
                `stackedLabel[${s}][${seg.categoryIndex}]`,
              );
              if (seg.labelPlacement === 'inside') {
                // 内置标签绝不宽于其所在段
                expect(seg.labelBox.width).toBeLessThanOrEqual(seg.rect.width + 0.5);
              } else {
                outsideLabels.push(seg.labelBox);
              }
            }
            // series[0] 包含极窄段（2%、3%），必定外置且外置标签之间绝不重叠
            if (s === 0) expect(outsideLabels.length).toBeGreaterThan(0);
            assertNoOverlap(outsideLabels, `stackedOutside[${s}]`);
            // 段宽与数值严格成正比
            const seg0 = row[0];
            const seg7 = row[7];
            if (seg0 && seg7 && seg0.value > 0) {
              expect(seg7.rect.width / seg0.rect.width).toBeCloseTo(seg7.value / seg0.value, 2);
            }
          }
        } else {
          // 竖屏 bars 切为横向条
          expect(lay.horizontalBars).toBe(vp.height > vp.width);
          // 柱高/柱宽与概率值严格等比
          const s0Items = lay.barItems.filter((item) => item.seriesIndex === 0);
          const first = s0Items[0];
          const last = s0Items[7];
          if (first && last && first.value > 0) {
            const ratio = lay.horizontalBars
              ? last.barRect.width / first.barRect.width
              : last.barRect.height / first.barRect.height;
            expect(ratio).toBeCloseTo(last.value / first.value, 2);
          }
          lay.barItems.forEach((item, i) => {
            assertInsideSafe(item.valueLabelBox, lay.grid.safe, `barValLabel[${i}]`);
          });
        }

        if (vp.height > vp.width && lay.residualBox) {
          const usedSpan = lay.residualBox.y + lay.residualBox.height - lay.grid.main.y;
          expect(usedSpan / lay.grid.main.height).toBeGreaterThanOrEqual(0.95);
        }
      }
    }
  });

  it('propose_scene_template 工具对两个新模板严格校验并在合法时产出待审修改卡', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lt-principle-p2-tool-'));
    const work = coreDomain.create('P2 原理模板工具测试', '16:9');
    const repo = WorkRepository.create(dir, work);
    const queue = new JobQueue();
    const editor = new WorkEditor(repo, new SessionLog(repo.index, () => {}), coreDomain, () => {});
    const inspector = {
      inspect: vi.fn(),
      smokeRenderSurface: vi.fn(async () => undefined),
    };
    const call = (input: unknown) =>
      videoTool(
        editor,
        queue,
        inspector,
        'propose_scene_template',
        input,
        new AbortController().signal,
      );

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

      const okMatrix = VideoToolSchemas.propose_scene_template.output.parse(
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

      const okDist = VideoToolSchemas.propose_scene_template.output.parse(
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

      // 无 customProps 时使用默认演示参数（供左侧元素库点击插入）
      const defaultMatrix = buildSceneTemplate('principle_matrix_grid');
      expect(defaultMatrix.meta.category).toBe('principle');
      const defaultDist = buildSceneTemplate('principle_distribution_compare');
      expect(defaultDist.meta.category).toBe('principle');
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
    const frame = renderCompiledFrame('principle_matrix_grid', props, {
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

    // 自动派生符号（在差值阶段 t=1.2s 验证底注，末帧验证公式，绝不出现硬编码的 a − b / a > b）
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
    const derivedDiffFrame = renderCompiledFrame('principle_distribution_compare', derivedProps, {
      width: 1920,
      height: 1080,
      localFrame: 42,
      totalFrames: 120,
    });
    expect(derivedDiffFrame.texts).toContain('计算差值 p − q');
    expect(derivedDiffFrame.texts.some((t) => t.includes('只保留 p > q 的正差额'))).toBe(true);
    expect(derivedDiffFrame.texts.some((t) => t.includes('a − b') || t.includes('a > b'))).toBe(
      false,
    );

    const derivedNormFrame = renderCompiledFrame('principle_distribution_compare', derivedProps, {
      width: 1920,
      height: 1080,
      localFrame: 96,
      totalFrames: 120,
    });
    expect(derivedNormFrame.texts).toContain('norm(max(0, p − q))');
    expect(derivedNormFrame.texts.some((t) => t.includes('a − b') || t.includes('a > b'))).toBe(
      false,
    );

    // 无可提取单字母符号时回退为 label 本身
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
    const fallbackDiffFrame = renderCompiledFrame('principle_distribution_compare', fallbackProps, {
      width: 1920,
      height: 1080,
      localFrame: 42,
      totalFrames: 120,
    });
    expect(fallbackDiffFrame.texts).toContain('计算差值 目标分布 − 草稿分布');
    expect(fallbackDiffFrame.texts.some((t) => t.includes('只保留 目标分布 > 草稿分布'))).toBe(
      true,
    );
    const fallbackNormFrame = renderCompiledFrame('principle_distribution_compare', fallbackProps, {
      width: 1920,
      height: 1080,
      localFrame: 96,
      totalFrames: 120,
    });
    expect(fallbackNormFrame.texts).toContain('norm(max(0, 目标分布 − 草稿分布))');

    // 显式覆盖 formulaLabel 与 footerNote
    const overrideProps: PrincipleDistributionCompareProps = {
      ...derivedProps,
      residual: {
        label: '重采样分布',
        show: true,
        formulaLabel: 'p′(x) = [p(x) − q(x)]₊ / Z',
        footerNote: '被拒三成概率按正残差补给「阴」',
      },
    };
    const overrideFrame = renderCompiledFrame('principle_distribution_compare', overrideProps, {
      width: 1920,
      height: 1080,
      localFrame: 90,
      totalFrames: 120,
    });
    expect(overrideFrame.texts).toContain('p′(x) = [p(x) − q(x)]₊ / Z');
    expect(overrideFrame.texts.some((t) => t.includes('被拒三成概率按正残差补给「阴」'))).toBe(
      true,
    );
  });
});
