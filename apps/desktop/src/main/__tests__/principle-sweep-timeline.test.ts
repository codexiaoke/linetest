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
  type PrincipleParamSweepProps,
  type PrincipleTimelineBarsProps,
  type WorkVisualTheme,
} from '@linetest/contracts';
import { transpileCustomSceneSource } from '../custom-scene-compiler.js';
import { JobQueue } from '../job-queue.js';
import { coreDomain } from '../ports.js';
import { PRINCIPLE_SUBTITLE_GAP_PX } from '../principle-template-base.js';
import {
  computeParamSweepLayout,
  paramSweepStepCount,
  PRINCIPLE_PARAM_SWEEP_DEFAULTS,
} from '../principle-template-param-sweep.js';
import {
  computeTimelineBarsLayout,
  computeTimelineMetrics,
  PRINCIPLE_TIMELINE_BARS_DEFAULTS,
  timelineBarsStepCount,
} from '../principle-template-timeline-bars.js';
import { buildPrincipleTemplate, type PrincipleRect } from '../principle-templates.js';
import { buildSceneTemplate } from '../scene-templates.js';
import { SessionLog } from '../session-log.js';
import { videoTool } from '../video-tools.js';
import { WorkEditor } from '../work-editor.js';
import { WorkRepository } from '../work-repository.js';

interface RecordedOp {
  readonly op: string;
  readonly args: readonly unknown[];
  readonly state?: Record<string, unknown>;
}

/** 轻量确定性 Mock Canvas 2D 上下文，记录全部绘制调用用于帧确定性与节拍揭示断言。 */
function createMockCanvas2D() {
  const ops: RecordedOp[] = [];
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
    rect(x: number, y: number, w: number, h: number) {
      ops.push({ op: 'rect', args: [round(x), round(y), round(w), round(h)] });
    },
    clip() {
      ops.push({ op: 'clip', args: [] });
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
      return { addColorStop: () => {} };
    },
    createRadialGradient() {
      return { addColorStop: () => {} };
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

function renderFrameForTest(
  templateId: 'principle_param_sweep' | 'principle_timeline_bars',
  props: Readonly<Record<string, unknown>>,
  opts: {
    width: number;
    height: number;
    localFrame: number;
    totalFrames: number;
    theme?: WorkVisualTheme;
  },
) {
  const built = buildPrincipleTemplate(templateId, props);
  const transpiled = transpileCustomSceneSource(built.code, `scenes/${templateId}.ts`, 'canvas2d');
  const mod = compileCustomSceneModule(transpiled, 'canvas2d');
  const rec = createMockCanvas2D();
  const fps = { numerator: 30, denominator: 1 };
  const timeSec = (opts.localFrame * fps.denominator) / fps.numerator;
  const progress = opts.totalFrames > 1 ? opts.localFrame / (opts.totalFrames - 1) : 0;
  mod.renderFrame({
    ctx2d: rec.ctx2d,
    clear: (color?: string) => {
      rec.ctx2d.clearRect(0, 0, opts.width, opts.height);
      if (color) {
        rec.ctx2d.fillStyle = color;
        rec.ctx2d.fillRect(0, 0, opts.width, opts.height);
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
    theme: opts.theme ?? DARK_THEME,
    props: built.defaultProps,
    motion: MOTION_TOOLKIT,
    rand: createDeterministicRng(`p3-test:${templateId}:${opts.localFrame}`),
    assets: {},
  });
  return { trace: JSON.stringify(rec.ops), ops: rec.ops, texts: rec.texts };
}

function assertInside(rect: PrincipleRect, container: PrincipleRect, label: string) {
  expect(rect.x, `${label}.x`).toBeGreaterThanOrEqual(container.x - 0.5);
  expect(rect.y, `${label}.y`).toBeGreaterThanOrEqual(container.y - 0.5);
  expect(rect.x + rect.width, `${label}.right`).toBeLessThanOrEqual(
    container.x + container.width + 0.5,
  );
  expect(rect.y + rect.height, `${label}.bottom`).toBeLessThanOrEqual(
    container.y + container.height + 0.5,
  );
  expect(rect.width, `${label}.width`).toBeGreaterThan(0);
  expect(rect.height, `${label}.height`).toBeGreaterThan(0);
}

function assertNoPairOverlap(rects: readonly PrincipleRect[], label: string) {
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i];
      const b = rects[j];
      if (!a || !b) continue;
      const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      expect(ox > 0.5 && oy > 0.5, `${label}[${i}] vs ${label}[${j}] overlap`).toBe(false);
    }
  }
}

describe('P3 原理模板：参数扫描曲线与时间线/甘特条', () => {
  it('两个模板同帧重复渲染与乱序抽帧在明暗主题下均逐指令完全一致', () => {
    const frames = [0, 24, 60, 114, 168, 209];
    const scrambled = [209, 60, 168, 0, 114, 24];

    for (const [id, props] of [
      ['principle_param_sweep', PRINCIPLE_PARAM_SWEEP_DEFAULTS],
      ['principle_timeline_bars', PRINCIPLE_TIMELINE_BARS_DEFAULTS],
    ] as const) {
      for (const theme of [DARK_THEME, LIGHT_THEME]) {
        const seq = new Map<number, string>();
        for (const f of frames) {
          const r1 = renderFrameForTest(id, props, {
            width: 1920,
            height: 1080,
            localFrame: f,
            totalFrames: 210,
            theme,
          });
          const r2 = renderFrameForTest(id, props, {
            width: 1920,
            height: 1080,
            localFrame: f,
            totalFrames: 210,
            theme,
          });
          expect(r1.trace).toBe(r2.trace);
          seq.set(f, r1.trace);
        }
        for (const f of scrambled) {
          const jumped = renderFrameForTest(id, props, {
            width: 1920,
            height: 1080,
            localFrame: f,
            totalFrames: 210,
            theme,
          });
          expect(jumped.trace).toBe(seq.get(f));
        }
      }
    }
  });

  it('principle_param_sweep 严格遵守 beats 揭示顺序且起草期不剧透游标读数与标注', () => {
    const props: PrincipleParamSweepProps = {
      ...PRINCIPLE_PARAM_SWEEP_DEFAULTS,
      beats: [0.5, 1.5, 2.5, 4.0, 5.5],
    };
    expect(paramSweepStepCount(props)).toBe(5);

    // t = 0.2s (< beats[0]=0.5s): 坐标系与标注均未出现
    const beforeAxis = renderFrameForTest('principle_param_sweep', props, {
      width: 1920,
      height: 1080,
      localFrame: 6,
      totalFrames: 210,
    });
    expect(beforeAxis.texts).not.toContain('草稿长度 k');
    expect(beforeAxis.texts).not.toContain('收益递减区');
    expect(beforeAxis.texts).not.toContain('高 α 峰值 2.78×');

    // t = 2.0s (已过坐标轴与曲线 1，未到游标 beats[3]=4.0s 与标注 beats[4]=5.5s): 显示待扫描，不剧透标注
    const midCurves = renderFrameForTest('principle_param_sweep', props, {
      width: 1920,
      height: 1080,
      localFrame: 60,
      totalFrames: 210,
    });
    expect(midCurves.texts).toContain('草稿长度 k');
    expect(midCurves.texts).toContain('待扫描');
    expect(midCurves.texts).not.toContain('收益递减区');
    expect(midCurves.texts).not.toContain('高 α 峰值 2.78×');

    // t = 6.2s (> beats[4]=5.5s): 区间带与点标注均已揭示
    const endFrame = renderFrameForTest('principle_param_sweep', props, {
      width: 1920,
      height: 1080,
      localFrame: 186,
      totalFrames: 210,
    });
    expect(endFrame.texts).toContain('收益递减区');
    expect(endFrame.texts).toContain('高 α 峰值 2.78×');
    expect(endFrame.texts).not.toContain('待扫描');
  });

  it('principle_timeline_bars 严格遵守 beats 揭示顺序：对比结论与加速比在结论步之前绝不剧透', () => {
    const props: PrincipleTimelineBarsProps = {
      ...PRINCIPLE_TIMELINE_BARS_DEFAULTS,
      beats: [0.4, 1.8, 3.2, 5.2],
    };
    expect(timelineBarsStepCount(props)).toBe(4);
    const metrics = computeTimelineMetrics(props);
    expect(metrics.baselineTotal).toBe(40);
    expect(metrics.compareTotal).toBe(14);
    expect(metrics.speedup).toBeCloseTo(40 / 14, 6);

    // t = 1.0s (基准组已现，对比组 beats[1]=1.8s 未到，结论 beats[3]=5.2s 未到)
    const early = renderFrameForTest('principle_timeline_bars', props, {
      width: 1920,
      height: 1080,
      localFrame: 30,
      totalFrames: 210,
    });
    expect(early.texts).toContain('大模型（串行）');
    expect(early.texts).not.toContain('大模型并行验收');
    expect(early.texts).not.toContain('2.86×');
    expect(early.texts).not.toContain('投机一轮结束 14ms');

    // t = 4.0s (游标扫描中，结论 beats[3]=5.2s 仍未到)
    const duringCursor = renderFrameForTest('principle_timeline_bars', props, {
      width: 1920,
      height: 1080,
      localFrame: 120,
      totalFrames: 210,
    });
    expect(duringCursor.texts).toContain('大模型并行验收');
    expect(duringCursor.texts).not.toContain('2.86×');

    // t = 6.2s (> beats[3]=5.2s): 加速比、总时长与标注全部揭示
    const final = renderFrameForTest('principle_timeline_bars', props, {
      width: 1920,
      height: 1080,
      localFrame: 186,
      totalFrames: 210,
    });
    expect(final.texts).toContain('2.86×');
    expect(final.texts).toContain('投机一轮结束 14ms');
  });

  it('16:9、720p 与 9:16 布局：最大数据上限下零越界、零重叠、字号达标、同比例尺且竖屏铺满主区', () => {
    const viewports = [
      { width: 1920, height: 1080 },
      { width: 1280, height: 720 },
      { width: 1080, height: 1920 },
    ];

    // 参数扫描曲线上限压力用例：3 条曲线 × 40 点 + 游标 + 4 个最满长点标注 + 4 个区间带
    const sweepStress: PrincipleParamSweepProps = {
      title: '满载参数扫描：批量大小与吞吐量、延迟综合曲线对照',
      xAxis: { label: '批处理大小 Batch Size', min: 1, max: 64, unit: 'req' },
      yAxis: { label: '系统综合吞吐量指标', unit: 'tok/s' },
      series: [
        {
          label: '超长曲线一吞吐量测试名称',
          points: Array.from({ length: 40 }, (_, i) => [
            1 + (i * 63) / 39,
            120 + i * 25 - i * i * 0.3,
          ]),
        },
        {
          label: '超长曲线二显存受限对照组',
          points: Array.from({ length: 40 }, (_, i) => [
            1 + (i * 63) / 39,
            90 + i * 16 - i * i * 0.2,
          ]),
        },
        {
          label: '超长曲线三低精度量化版本',
          points: Array.from({ length: 40 }, (_, i) => [
            1 + (i * 63) / 39,
            150 + i * 30 - i * i * 0.35,
          ]),
        },
      ],
      marker: { from: 1, to: 64, seriesIndex: 0, label: 'BS' },
      annotations: {
        bands: [
          { from: 1, to: 12, label: '极低负载访存瓶颈区间带', tone: 'neutral' },
          { from: 14, to: 28, label: '线性加速最佳甜蜜区间带', tone: 'positive' },
          { from: 30, to: 46, label: '算力饱和边际递减区间带', tone: 'warning' },
          { from: 48, to: 64, label: '显存抖动延迟恶化区间带', tone: 'negative' },
        ],
        points: [
          { x: 8, seriesIndex: 0, label: '起步加速拐点处标注一', tone: 'accent' },
          { x: 24, seriesIndex: 2, label: '量化方案吞吐峰值点二', tone: 'positive' },
          { x: 40, seriesIndex: 0, label: '标准方案最优甜点位置', tone: 'warning' },
          { x: 58, seriesIndex: 1, label: '显存带宽饱和回落点四', tone: 'negative' },
        ],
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
      for (const sc of [PRINCIPLE_PARAM_SWEEP_DEFAULTS, sweepStress]) {
        const lay = computeParamSweepLayout(vp.width, vp.height, sc);
        expect(lay.grid.safe.y + lay.grid.safe.height).toBeLessThanOrEqual(maxSafeBottom + 0.5);
        assertInside(lay.header, lay.grid.safe, 'sweep.header');
        assertInside(lay.chartCard, lay.grid.safe, 'sweep.chartCard');
        assertInside(lay.plotRect, lay.chartCard, 'sweep.plotRect');
        assertInside(lay.legendBox, lay.grid.safe, 'sweep.legendBox');
        if (lay.readoutBox) {
          assertInside(lay.readoutBox, lay.grid.safe, 'sweep.readoutBox');
          assertNoPairOverlap([lay.chartCard, lay.readoutBox], 'sweep.chartVsReadout');
        }
        // 图例绝不遮挡绘图区
        assertNoPairOverlap([lay.plotRect, lay.legendBox], 'sweep.plotVsLegend');
        assertNoPairOverlap(lay.legendItemBoxes, 'sweep.legendItem');
        // 区间带与点标注全部在绘图区内且互相不重叠
        lay.bandLabelBoxes.forEach((b, i) => assertInside(b, lay.plotRect, `sweep.band[${i}]`));
        lay.pointLabelBoxes.forEach((b, i) => assertInside(b, lay.plotRect, `sweep.point[${i}]`));
        assertNoPairOverlap([...lay.bandLabelBoxes, ...lay.pointLabelBoxes], 'sweep.annotations');

        // 1080p 基准字号下限断言（主 >= 40px、次 >= 28px、最小刻度 >= 24px）
        if (Math.min(vp.width, vp.height) === 1080) {
          expect(lay.fontSizes.titlePx).toBeGreaterThanOrEqual(40);
          expect(lay.fontSizes.primaryValuePx).toBeGreaterThanOrEqual(40);
          expect(lay.fontSizes.secondaryPx).toBeGreaterThanOrEqual(28);
          expect(lay.fontSizes.tickPx).toBeGreaterThanOrEqual(24);
        }
        // 竖屏 9:16 纵向铺满主区域（>= 90%）且图例位于图表下方
        if (vp.height > vp.width) {
          const topY = lay.readoutBox ? lay.readoutBox.y : lay.chartCard.y;
          const bottomY = lay.legendBox.y + lay.legendBox.height;
          expect((bottomY - topY) / lay.grid.main.height).toBeGreaterThanOrEqual(0.95);
          expect(lay.legendBox.y).toBeGreaterThan(lay.chartCard.y + lay.chartCard.height);
        }
      }
    }

    // 时间线/甘特条上限压力用例：对比模式 6 条总泳道 + 16 窄段 + 4 个满长标注
    const timelineStress: PrincipleTimelineBarsProps = {
      title: '满载时间线对比：六泳道流水线并行气泡与计算访存重叠',
      timeAxis: { label: '执行时钟周期', unit: 'cycle', max: 64 },
      lanes: [
        {
          label: '阶段零超长泳道名称测试',
          segments: Array.from({ length: 16 }, (_, i) => ({
            start: i * 4,
            end: i * 4 + 3.5,
            label: `超长段标${i + 1}`,
            kind: i % 2 === 0 ? 'compute' : 'memory',
          })),
        },
        {
          label: '阶段一超长泳道名称测试',
          segments: [
            { start: 0, end: 8, label: '气泡', kind: 'idle' },
            { start: 8, end: 60, label: '长计算主段完整可见', kind: 'compute' },
          ],
        },
        {
          label: '阶段二超长泳道名称测试',
          segments: [
            { start: 0, end: 16, label: '等待', kind: 'idle' },
            { start: 16, end: 64, label: '后向传播', kind: 'verify' },
          ],
        },
      ],
      compare: {
        baselineLabel: '传统流水线排布基准组',
        compareLabel: '交错微批次优化对比组',
        lanes: [
          {
            label: '优化阶段零超长泳道名称',
            segments: [
              { start: 0, end: 12, label: '草稿', kind: 'draft' },
              { start: 12, end: 36, label: '通过主段', kind: 'accepted' },
            ],
          },
          {
            label: '优化阶段一超长泳道名称',
            segments: [
              { start: 4, end: 10, label: '拒', kind: 'rejected' },
              { start: 10, end: 40, label: '访存重叠计算', kind: 'memory' },
            ],
          },
          {
            label: '优化阶段二超长泳道名称',
            segments: [{ start: 8, end: 42, label: '交错并行段', kind: 'compute' }],
          },
        ],
      },
      cursor: { from: 0, to: 64, label: '周期' },
      annotations: [
        { at: 8, label: '首个气泡出现时刻标注一', tone: 'warning' },
        { at: 24, label: '计算访存重叠临界点二', tone: 'accent' },
        { at: 42, label: '优化方案全部收束点三', tone: 'positive' },
        { at: 64, label: '传统方案最终完成点四', tone: 'negative' },
      ],
      summary: '交错微批次压缩气泡，总周期从 64 降至 42',
    };

    for (const vp of viewports) {
      const subtitleTopPx = computeSubtitleOccupiedBounds({
        widthPx: vp.width,
        heightPx: vp.height,
        aspectRatio: vp.height > vp.width ? '9:16' : '16:9',
      }).topPx;
      const unit = Math.min(vp.width, vp.height) / 1080;
      const maxSafeBottom = subtitleTopPx - PRINCIPLE_SUBTITLE_GAP_PX * unit;
      for (const tc of [PRINCIPLE_TIMELINE_BARS_DEFAULTS, timelineStress]) {
        const lay = computeTimelineBarsLayout(vp.width, vp.height, tc);
        expect(lay.grid.safe.y + lay.grid.safe.height).toBeLessThanOrEqual(maxSafeBottom + 0.5);
        assertInside(lay.header, lay.grid.safe, 'tl.header');
        assertInside(lay.ganttCard, lay.grid.safe, 'tl.ganttCard');
        assertInside(lay.legendBox, lay.grid.safe, 'tl.legendBox');
        assertInside(lay.trackRect, lay.ganttCard, 'tl.trackRect');
        if (lay.summaryBox) {
          assertInside(lay.summaryBox, lay.grid.safe, 'tl.summaryBox');
          assertNoPairOverlap([lay.ganttCard, lay.summaryBox], 'tl.ganttVsSummary');
        }
        // 对比模式下两组时间比例尺必须严格相等
        expect(lay.compareScalePxPerUnit).toBe(lay.baselineScalePxPerUnit);

        // 所有泳道标签与段条均在安全区内，竖屏标签位于泳道正上方
        lay.lanes.forEach((lane, i) => {
          assertInside(lane.labelBox, lay.ganttCard, `tl.laneLabel[${i}]`);
          assertInside(lane.trackBox, lay.trackRect, `tl.laneTrack[${i}]`);
          if (vp.height > vp.width) {
            expect(lane.labelBox.y + lane.labelBox.height).toBeLessThanOrEqual(
              lane.trackBox.y + 0.5,
            );
          }
          lane.segments.forEach((seg, j) => {
            assertInside(seg.rect, lane.trackBox, `tl.seg[${i}][${j}]`);
          });
        });

        // 时间点标注零越界、零重叠
        lay.annotationBoxes.forEach((b, i) => assertInside(b, lay.ganttCard, `tl.ann[${i}]`));
        assertNoPairOverlap(lay.annotationBoxes, 'tl.ann');

        // 1080p 字号下限断言
        if (Math.min(vp.width, vp.height) === 1080) {
          expect(lay.fontSizes.titlePx).toBeGreaterThanOrEqual(40);
          expect(lay.fontSizes.primaryValuePx).toBeGreaterThanOrEqual(40);
          expect(lay.fontSizes.secondaryPx).toBeGreaterThanOrEqual(28);
          expect(lay.fontSizes.tickPx).toBeGreaterThanOrEqual(24);
        }
        // 竖屏 9:16 纵向铺满主区域
        if (vp.height > vp.width && lay.summaryBox) {
          const totalSpan = lay.summaryBox.y + lay.summaryBox.height - lay.legendBox.y;
          expect(totalSpan / lay.grid.main.height).toBeGreaterThanOrEqual(0.95);
        }
      }
    }

    // 窄段文字自动隐藏、宽段文字正常显示
    const narrowCheck = computeTimelineBarsLayout(1920, 1080, timelineStress);
    const firstLaneSegs = narrowCheck.lanes[0]?.segments ?? [];
    expect(firstLaneSegs.every((s) => s.labelMode === 'hidden')).toBe(true);
    const secondLaneWideSeg = narrowCheck.lanes[1]?.segments[1];
    expect(secondLaneWideSeg?.labelMode).toBe('inside');
  });

  it('propose_scene_template 工具对 P3 两个模板返回字段级中文报错并在合法参数下产出待审修改卡', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lt-principle-p3-'));
    const work = coreDomain.create('P3 原理模板工具测试', '16:9');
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
          summary: '非法曲线参数',
          templateId: 'principle_param_sweep',
          startTick: 0,
          props: { title: '只有标题' },
        }),
      ).rejects.toThrow(/原理模板 principle_param_sweep 参数校验失败.*xAxis.*series/);

      await expect(
        call({
          summary: '非法时间线参数',
          templateId: 'principle_timeline_bars',
          startTick: 0,
          props: { title: '只有标题' },
        }),
      ).rejects.toThrow(/原理模板 principle_timeline_bars 参数校验失败.*lanes/);

      expect(inspector.smokeRenderSurface).not.toHaveBeenCalled();

      const okSweep = VideoToolSchemas.propose_scene_template.output.parse(
        await call({
          summary: '插入参数扫描曲线',
          templateId: 'principle_param_sweep',
          startTick: 0,
          props: PRINCIPLE_PARAM_SWEEP_DEFAULTS,
        }),
      );
      expect(okSweep.card.status).toBe('pending');
      expect(okSweep.stagingPath).toMatch(/^scenes\/\.staging\/principle_param_sweep-/);

      const okTimeline = VideoToolSchemas.propose_scene_template.output.parse(
        await call({
          summary: '插入时间线对比',
          templateId: 'principle_timeline_bars',
          startTick: 360_000,
          props: PRINCIPLE_TIMELINE_BARS_DEFAULTS,
        }),
      );
      expect(okTimeline.card.status).toBe('pending');
      expect(okTimeline.stagingPath).toMatch(/^scenes\/\.staging\/principle_timeline_bars-/);
      expect(inspector.smokeRenderSurface).toHaveBeenCalledTimes(2);

      // 默认构建验证
      const defaultSweep = buildSceneTemplate('principle_param_sweep');
      expect(defaultSweep.meta.category).toBe('principle');
      const defaultTimeline = buildSceneTemplate('principle_timeline_bars');
      expect(defaultTimeline.meta.category).toBe('principle');
    } finally {
      queue.close();
      repo.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('principle_param_sweep 支持 marker.syncWithCurve 同步生长与侧栏静态 formula 上下标块', () => {
    const syncProps: PrincipleParamSweepProps = {
      ...PRINCIPLE_PARAM_SWEEP_DEFAULTS,
      marker: { from: 1, to: 8, seriesIndex: 0, label: 'k', syncWithCurve: true },
      formula: {
        label: '期望接受长度',
        expression: 'E[L] = (1 - α^{k+1}) / (1 - α)',
        note: 'k 越大，几何级数边际收益递减',
      },
      beats: [0.4, 1.4, 4.6],
    };
    // syncWithCurve 合并多条曲线与游标为单步推进：坐标轴(1) + 同步扫描(1) + 标注(1) = 3
    expect(paramSweepStepCount(syncProps)).toBe(3);

    for (const vp of [
      { width: 1920, height: 1080 },
      { width: 1080, height: 1920 },
    ]) {
      const lay = computeParamSweepLayout(vp.width, vp.height, syncProps);
      expect(lay.formulaBox).toBeDefined();
      if (lay.formulaBox) {
        assertInside(lay.formulaBox, lay.grid.safe, `sweep.formulaBox(${vp.width}x${vp.height})`);
        assertNoPairOverlap(
          [lay.chartCard, lay.formulaBox, ...(lay.readoutBox ? [lay.readoutBox] : [])],
          `sweep.cards(${vp.width}x${vp.height})`,
        );
      }
    }

    // 字符串简写也合法且分配 formulaBox
    const stringFormulaProps: PrincipleParamSweepProps = {
      ...syncProps,
      formula: 'S_k = 1 + α + α^2',
    };
    expect(computeParamSweepLayout(1920, 1080, stringFormulaProps).formulaBox).toBeDefined();

    // 同步推进中段（t=2.4s）vs 末段（t=5.2s）：曲线折线最右 X 应随游标同步增长
    const mid = renderFrameForTest('principle_param_sweep', syncProps, {
      width: 1920,
      height: 1080,
      localFrame: 72,
      totalFrames: 180,
    });
    const end = renderFrameForTest('principle_param_sweep', syncProps, {
      width: 1920,
      height: 1080,
      localFrame: 156,
      totalFrames: 180,
    });
    const plotLay = computeParamSweepLayout(1920, 1080, syncProps).plotRect;
    const maxCurveLineX = (ops: readonly RecordedOp[]) => {
      // 曲线用 lineTo 且 y 位于绘图区内部（排除水平网格线：网格线是从 plotRect.x 到 plotRect.x + plotRect.width 的单条线段）
      let maxX = 0;
      for (let i = 1; i < ops.length; i++) {
        const cur = ops[i];
        const prev = ops[i - 1];
        if (!cur || !prev || cur.op !== 'lineTo' || prev.op !== 'lineTo') continue;
        const x = Number(cur.args[0] ?? 0);
        const y = Number(cur.args[1] ?? 0);
        if (
          x >= plotLay.x &&
          x <= plotLay.x + plotLay.width + 1 &&
          y >= plotLay.y &&
          y <= plotLay.y + plotLay.height + 1
        ) {
          maxX = Math.max(maxX, x);
        }
      }
      return maxX;
    };
    expect(maxCurveLineX(mid.ops)).toBeGreaterThan(plotLay.x + 20);
    expect(maxCurveLineX(end.ops)).toBeGreaterThan(maxCurveLineX(mid.ops) + 150);

    // 静态公式块包含解析后的上下标文本，且不随游标消失
    expect(mid.texts).toContain('期望接受长度');
    expect(mid.texts).toContain('k+1');
    expect(mid.texts.some((t) => t.includes('几何级数边际收益递减'))).toBe(true);
    expect(end.texts).toContain('k+1');
  });

  it('principle_timeline_bars 支持 stepMode: segment 逐段揭示与 elapsedHud 累计计时器', () => {
    const segProps: PrincipleTimelineBarsProps = {
      title: '逐段揭示与累计计时验证',
      timeAxis: { label: '耗时', unit: 'ms', max: 40 },
      lanes: [
        {
          label: '草稿生成',
          segments: [
            { start: 0, end: 10, label: '词一', kind: 'draft' },
            { start: 10, end: 20, label: '词二', kind: 'draft' },
          ],
        },
        {
          label: '大模型验收',
          segments: [
            { start: 20, end: 30, label: '词三', kind: 'verify' },
            { start: 30, end: 40, label: '词四', kind: 'accepted' },
          ],
        },
      ],
      stepMode: 'segment',
      elapsedHud: { show: true, label: '已耗总时长' },
      beats: [0.5, 1.5, 2.5, 3.5],
      summary: '四段顺次揭示总耗时 40ms',
    };
    // 4 段 + 1 结论 = 5 步
    expect(timelineBarsStepCount(segProps)).toBe(5);

    for (const vp of [
      { width: 1920, height: 1080 },
      { width: 1080, height: 1920 },
    ]) {
      const lay = computeTimelineBarsLayout(vp.width, vp.height, segProps);
      expect(lay.hudBox).toBeDefined();
      if (lay.hudBox) {
        assertInside(lay.hudBox, lay.grid.safe, `tl.hudBox(${vp.width}x${vp.height})`);
        assertNoPairOverlap(
          [lay.hudBox, lay.legendBox],
          `tl.hudVsLegend(${vp.width}x${vp.height})`,
        );
        assertNoPairOverlap([lay.hudBox, lay.trackRect], `tl.hudVsTrack(${vp.width}x${vp.height})`);
        if (vp.height > vp.width) {
          assertNoPairOverlap(
            [lay.hudBox, lay.ganttCard],
            `tl.hudVsGantt(${vp.width}x${vp.height})`,
          );
        }
      }
    }

    // t = 1.0s：仅「词一」揭示（10ms），词二/词三/词四均不剧透
    const s1 = renderFrameForTest('principle_timeline_bars', segProps, {
      width: 1920,
      height: 1080,
      localFrame: 30,
      totalFrames: 180,
    });
    expect(s1.texts).toContain('词一');
    expect(s1.texts).not.toContain('词二');
    expect(s1.texts).not.toContain('词三');
    expect(s1.texts).not.toContain('词四');
    expect(s1.texts).toContain('已耗总时长');

    // t = 2.9s：已过 beats[2]=2.5s，词一/词二/词三揭示，词四尚未到 beats[3]=3.5s
    const s3 = renderFrameForTest('principle_timeline_bars', segProps, {
      width: 1920,
      height: 1080,
      localFrame: 87,
      totalFrames: 180,
    });
    expect(s3.texts).toContain('词一');
    expect(s3.texts).toContain('词二');
    expect(s3.texts).toContain('词三');
    expect(s3.texts).not.toContain('词四');

    // t = 4.6s：4 段全部揭示，累计计时达到 40ms
    const s4 = renderFrameForTest('principle_timeline_bars', segProps, {
      width: 1920,
      height: 1080,
      localFrame: 138,
      totalFrames: 180,
    });
    expect(s4.texts).toContain('词四');
    expect(s4.texts.some((t) => t.includes('40ms'))).toBe(true);
  });
});
