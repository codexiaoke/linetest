import { describe, expect, it, vi } from 'vitest';
import {
  compileCustomSceneModule,
  MOTION_TOOLKIT,
  createDeterministicRng,
} from '@linetest/scene-runtime';
import {
  VideoToolSchemas,
  type PrincipleFormulaStageProps,
  type PrincipleTokenStreamProps,
  type WorkVisualTheme,
} from '@linetest/contracts';
import { transpileCustomSceneSource } from '../custom-scene-compiler.js';
import { JobQueue } from '../job-queue.js';
import { coreDomain } from '../ports.js';
import {
  buildPrincipleTemplate,
  computeFormulaStageLayout,
  computeTokenStreamLayout,
  derivePrincipleTheme,
  formulaStageStepCount,
  parseMathRuns,
  PRINCIPLE_WRAP_NO_END_CHARS,
  PRINCIPLE_WRAP_NO_START_CHARS,
  principleBeatProgress,
  resolvePrincipleBeats,
  tokenStreamStepCount,
  wrapPrincipleTextLines,
  type PrincipleRect,
} from '../principle-templates.js';
import { buildSceneTemplate } from '../scene-templates.js';
import { SessionLog } from '../session-log.js';
import { videoTool } from '../video-tools.js';
import { WorkEditor } from '../work-editor.js';
import { WorkRepository } from '../work-repository.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

interface MockDrawOp {
  readonly op: string;
  readonly args: readonly unknown[];
  readonly state?: Record<string, unknown>;
}

/** 轻量确定性 Mock Canvas 2D 上下文，记录全部绘制指令与绘制文本以校验帧确定性与节拍揭示。 */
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

function renderCompiledFrame(
  templateId: 'principle_token_stream' | 'principle_formula_stage',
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
  const recorder = createRecordingCanvas2D();
  const fps = { numerator: 30, denominator: 1 };
  const timeSec = (opts.localFrame * fps.denominator) / fps.numerator;
  const progress = opts.totalFrames > 1 ? opts.localFrame / (opts.totalFrames - 1) : 0;
  const theme = opts.theme ?? DARK_THEME;
  mod.renderFrame({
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
    props: built.defaultProps,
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

function assertNoOverlap(rects: readonly PrincipleRect[]) {
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i];
      const b = rects[j];
      if (!a || !b) continue;
      const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      expect(overlapX > 0.5 && overlapY > 0.5).toBe(false);
    }
  }
}

describe('原理模板底座、帧确定性、安全区布局与节拍驱动', () => {
  it('主题派生在暗底与亮底主题下分别产出高对比语义色板', () => {
    const dark = derivePrincipleTheme(DARK_THEME);
    const light = derivePrincipleTheme(LIGHT_THEME);
    expect(dark.dark).toBe(true);
    expect(light.dark).toBe(false);
    expect(dark.positive).not.toBe(light.positive);
    expect(dark.negative).not.toBe(light.negative);
    expect(dark.warning).not.toBe(light.warning);
  });

  it('上下标解析器正确拆分 x^2、x_i、α^{k+1}、组合上下标与未闭合容错', () => {
    expect(parseMathRuns('x^2')).toEqual([
      { kind: 'text', value: 'x' },
      { kind: 'script', sup: '2' },
    ]);
    expect(parseMathRuns('x_i')).toEqual([
      { kind: 'text', value: 'x' },
      { kind: 'script', sub: 'i' },
    ]);
    expect(parseMathRuns('α^{k+1}')).toEqual([
      { kind: 'text', value: 'α' },
      { kind: 'script', sup: 'k+1' },
    ]);
    expect(parseMathRuns('p_{target}(x_i^2)')).toEqual([
      { kind: 'text', value: 'p' },
      { kind: 'script', sub: 'target' },
      { kind: 'text', value: '(x' },
      { kind: 'script', sub: 'i', sup: '2' },
      { kind: 'text', value: ')' },
    ]);
    expect(parseMathRuns('a^{unclosed')).toEqual([
      { kind: 'text', value: 'a' },
      { kind: 'script', sup: 'unclosed' },
    ]);
  });

  it('节拍求值：给定 beats 时第 i 步在 beats[i] 之前未揭示、之后已揭示；缺省时按时长均分', () => {
    const beats = [0.6, 1.8, 3.2, 4.8];
    const dur = 6;
    for (let i = 0; i < beats.length; i++) {
      const beat = beats[i] ?? 0;
      expect(principleBeatProgress(beat - 0.05, beats, i, beats.length, dur)).toBe(0);
      expect(principleBeatProgress(beat + 0.12, beats, i, beats.length, dur)).toBeGreaterThan(0);
      expect(principleBeatProgress(beat + 0.6, beats, i, beats.length, dur)).toBe(1);
    }

    // 缺省 beats 时按总时长均分
    const even = resolvePrincipleBeats(undefined, 4, 10);
    expect(even).toHaveLength(4);
    const [b0 = 0, b1 = 0, b2 = 0, b3 = 0] = even;
    const step0 = b1 - b0;
    const step1 = b2 - b1;
    const step2 = b3 - b2;
    expect(step0).toBeCloseTo(step1, 6);
    expect(step1).toBeCloseTo(step2, 6);
  });

  it('两个原理模板同帧重复渲染完全一致，且乱序抽帧与顺序抽帧逐指令一致', () => {
    const tokenProps: PrincipleTokenStreamProps = {
      title: '草稿生成与验收',
      context: '天气预报：',
      producer: '草稿模型',
      verifier: '大模型',
      tokens: [
        { text: '明天', state: 'accepted', note: '通过' },
        { text: '转', state: 'accepted' },
        { text: '晴', state: 'rejected', note: '被拒' },
        { text: '。', state: 'draft' },
        { text: '阴', state: 'resampled', note: '补采' },
      ],
      beats: [0.6, 1.4, 2.2, 3.0, 3.8, 4.8, 6.2],
    };
    const formulaProps: PrincipleFormulaStageProps = {
      title: '接受概率推导',
      lhs: 'P_{acc}(x) =',
      terms: [
        { text: 'min(1,', note: '上限 100%', tone: 'neutral' },
        { text: 'p(x)', note: '大模型目标概率', tone: 'positive' },
        { text: '÷ q(x))', note: '草稿提议概率', tone: 'accent' },
      ],
      result: 'α^{k+1} = 50%',
      beats: [0.3, 1.0, 2.0, 3.0, 4.0, 5.0],
    };

    const frames = [0, 24, 54, 96, 150, 209];
    const scrambled = [209, 54, 150, 0, 96, 24];

    for (const [id, props] of [
      ['principle_token_stream', tokenProps],
      ['principle_formula_stage', formulaProps],
    ] as const) {
      for (const theme of [DARK_THEME, LIGHT_THEME]) {
        const sequential = new Map<number, string>();
        for (const f of frames) {
          const first = renderCompiledFrame(id, props, {
            width: 1920,
            height: 1080,
            localFrame: f,
            totalFrames: 210,
            theme,
          });
          const second = renderCompiledFrame(id, props, {
            width: 1920,
            height: 1080,
            localFrame: f,
            totalFrames: 210,
            theme,
          });
          expect(first.trace).toBe(second.trace);
          sequential.set(f, first.trace);
        }
        for (const f of scrambled) {
          const jumped = renderCompiledFrame(id, props, {
            width: 1920,
            height: 1080,
            localFrame: f,
            totalFrames: 210,
            theme,
          });
          expect(jumped.trace).toBe(sequential.get(f));
        }
      }
    }
  });

  it('实帧渲染严格遵循 beats：各步骤在对应 beats[i] 之前不出现、之后出现', () => {
    const tokenProps: PrincipleTokenStreamProps = {
      title: '节拍验证',
      producer: '小模型',
      verifier: '大模型',
      tokens: [
        { text: '词甲', state: 'accepted' },
        { text: '词乙', state: 'rejected' },
        { text: '词丙', state: 'resampled' },
      ],
      beats: [1.0, 2.0, 3.0, 4.5, 6.0],
    };
    expect(tokenStreamStepCount(tokenProps)).toBe(5);

    // t = 0.5s（第 15 帧）：词甲尚未到 beats[0]=1.0s
    const beforeT0 = renderCompiledFrame('principle_token_stream', tokenProps, {
      width: 1920,
      height: 1080,
      localFrame: 15,
      totalFrames: 240,
    });
    expect(beforeT0.texts).not.toContain('词甲');
    expect(beforeT0.texts).not.toContain('词乙');

    // t = 1.5s（第 45 帧）：词甲已出现，词乙未到 beats[1]=2.0s
    const afterT0 = renderCompiledFrame('principle_token_stream', tokenProps, {
      width: 1920,
      height: 1080,
      localFrame: 45,
      totalFrames: 240,
    });
    expect(afterT0.texts).toContain('词甲');
    expect(afterT0.texts).not.toContain('词乙');
    expect(afterT0.texts.some((t) => t.includes('通过 1 个 + 补 1 个'))).toBe(false);

    // t = 6.8s（第 204 帧）：汇总已出现
    const afterSummary = renderCompiledFrame('principle_token_stream', tokenProps, {
      width: 1920,
      height: 1080,
      localFrame: 204,
      totalFrames: 240,
    });
    expect(afterSummary.texts).toContain('通过 1 个 + 补 1 个');

    // 公式舞台节拍测试
    const formulaProps: PrincipleFormulaStageProps = {
      title: '阶乘公式',
      lhs: 'F_n =',
      terms: [
        { text: 'α^2', note: '二次项' },
        { text: '+ β_i', note: '偏置项' },
      ],
      result: '最终收敛',
      beats: [0.5, 1.5, 2.5, 3.5, 4.5],
    };
    expect(formulaStageStepCount(formulaProps)).toBe(5);

    // t = 0.2s（第 6 帧）：标题尚未到 beats[0]=0.5s
    const beforeTitle = renderCompiledFrame('principle_formula_stage', formulaProps, {
      width: 1920,
      height: 1080,
      localFrame: 6,
      totalFrames: 180,
    });
    expect(beforeTitle.texts).not.toContain('阶乘公式');

    // t = 2.0s（第 60 帧）：标题和 lhs 已出现，第 1 项 α^2 未到 beats[2]=2.5s
    const afterLhs = renderCompiledFrame('principle_formula_stage', formulaProps, {
      width: 1920,
      height: 1080,
      localFrame: 60,
      totalFrames: 180,
    });
    expect(afterLhs.texts).toContain('阶乘公式');
    expect(afterLhs.texts).toContain('F');
    expect(afterLhs.texts).not.toContain('二次项');

    // t = 5.2s（第 156 帧）：全部项和结论均已揭示
    const afterResult = renderCompiledFrame('principle_formula_stage', formulaProps, {
      width: 1920,
      height: 1080,
      localFrame: 156,
      totalFrames: 180,
    });
    expect(afterResult.texts).toContain('二次项');
    expect(afterResult.texts).toContain('偏置项');
    expect(afterResult.texts).toContain('最终收敛');
  });

  it('共享折行：标点不落行首、开括号不落行尾、英文与数字原子不拆、超长原子硬拆、空串与单字符行宽安全', () => {
    const measure = (str: string) => {
      let w = 0;
      for (const ch of str) {
        w += (ch.codePointAt(0) ?? 0) >= 0x2e80 ? 28 : 16;
      }
      return w;
    };

    // 1. 空串返回空数组
    expect(wrapPrincipleTextLines('', 200, measure)).toEqual([]);

    // 2. 中文避头（行首不含标点/闭括号）与避尾（行尾不含开括号/前引号）
    const samples = [
      '当第 14 步草稿概率 q(x) 超过目标 p(x)，直接按比例抽样（见式 2）；不拆数字！',
      '被拒后改从「正残差分布」补采，保证最终输出与大模型 100% 一致。',
      '前文共包含全部特征向量与目标函数 p(x)，经第 14 步「因果掩码」后留（前文）！',
      '算法在步骤 14、15、16 连续命中，加速比达到 2.74×（详见「表 3」）。',
    ];
    for (const width of [220, 260, 300, 340, 380, 420]) {
      for (const text of samples) {
        const lines = wrapPrincipleTextLines(text, width, measure);
        expect(lines.length).toBeGreaterThanOrEqual(1);
        for (let idx = 0; idx < lines.length; idx++) {
          const line = lines[idx] ?? '';
          const chars = Array.from(line);
          expect(chars.length).toBeGreaterThan(0);
          if (idx > 0) {
            const first = chars[0] ?? '';
            expect(
              PRINCIPLE_WRAP_NO_START_CHARS.includes(first),
              `width=${width} 行首不得出现禁则标点 "${first}" in ${JSON.stringify(lines)}`,
            ).toBe(false);
          }
          if (idx < lines.length - 1) {
            const last = chars[chars.length - 1] ?? '';
            expect(
              PRINCIPLE_WRAP_NO_END_CHARS.includes(last),
              `width=${width} 行尾不得残留开括号/前引号 "${last}" in ${JSON.stringify(lines)}`,
            ).toBe(false);
          }
        }
        // 数字 14 与公式原子 p(x) / q(x) / 100% 绝不被跨行拆开
        const joined = lines.join('|');
        if (text.includes('14')) expect(joined).toContain('14');
        if (text.includes('p(x)')) expect(joined).toContain('p(x)');
        if (text.includes('q(x)')) expect(joined).toContain('q(x)');
        if (text.includes('100%')) expect(joined).toContain('100%');
      }
    }

    // 3. 精准边界：14 与 p(x) 恰好跨行时整体下移，不被拆成 1/4 或 p(/x)
    const numLines = wrapPrincipleTextLines('这是第14步测试', 28 * 3 + 16, measure);
    expect(numLines.some((l) => l.includes('14'))).toBe(true);
    expect(numLines.some((l) => l.endsWith('1'))).toBe(false);

    const exprLines = wrapPrincipleTextLines('目标函数p(x)对比', 28 * 4 + 32, measure);
    expect(exprLines.some((l) => l.includes('p(x)'))).toBe(true);

    // 4. 超长原子（自身宽度超过整行宽）按字符硬拆，不丢字
    const longAtom = 'SuperLongToken1234567890';
    const splitLong = wrapPrincipleTextLines(longAtom, 16 * 6, measure);
    expect(splitLong.length).toBeGreaterThan(2);
    expect(splitLong.join('')).toBe(longAtom);
    for (const line of splitLong) {
      expect(measure(line)).toBeLessThanOrEqual(16 * 6);
    }

    // 5. 单字符行宽：有限步收敛且保留全部字符
    const singleCjk = wrapPrincipleTextLines('你好，世界', 28, measure);
    expect(singleCjk.join('')).toBe('你好，世界');
    expect(singleCjk.length).toBeGreaterThanOrEqual(4);

    const singleAscii = wrapPrincipleTextLines('14ab', 16, measure);
    expect(singleAscii).toEqual(['1', '4', 'a', 'b']);

    // 6. 编译后实帧渲染验证：公式舞台长注释经 pen.wrappedText 输出后同样满足避头尾与防拆
    const rendered = renderCompiledFrame(
      'principle_formula_stage',
      {
        title: '折行实帧校验',
        lhs: 'P_{acc}(x) =',
        terms: [
          {
            text: 'p(x) ÷ q(x)',
            note: '当第 14 步草稿概率 q(x) 超过目标 p(x)，直接按比例抽样（见式 2）；不拆数字！',
            tone: 'accent',
          },
        ],
        beats: [0.1, 0.2, 0.3],
      },
      { width: 1080, height: 1920, localFrame: 120, totalFrames: 180 },
    );
    const noteLines = rendered.texts.filter(
      (s) => s.includes('14') || s.includes('超过目标') || s.includes('抽样') || s.includes('不拆'),
    );
    expect(noteLines.length).toBeGreaterThanOrEqual(2);
    expect(noteLines.join('|')).toContain('14');
    expect(noteLines.join('|')).toContain('q(x)');
    expect(noteLines.join('|')).toContain('p(x)');
    for (let idx = 0; idx < noteLines.length; idx++) {
      const chars = Array.from(noteLines[idx] ?? '');
      expect(PRINCIPLE_WRAP_NO_START_CHARS.includes(chars[0] ?? '')).toBe(false);
      if (idx < noteLines.length - 1) {
        expect(PRINCIPLE_WRAP_NO_END_CHARS.includes(chars[chars.length - 1] ?? '')).toBe(false);
      }
    }
  });

  it('16:9 与 9:16 布局：两个模板关键元素均在安全区内且绝不侵入底部字幕区，竖屏纵向铺满主区且字号达标', () => {
    const viewports = [
      { width: 1920, height: 1080, maxSafeBottomRatio: 0.82 },
      { width: 1280, height: 720, maxSafeBottomRatio: 0.82 },
      { width: 1080, height: 1920, maxSafeBottomRatio: 0.8 },
    ];

    const tokenCases: Pick<PrincipleTokenStreamProps, 'context' | 'tokens' | 'verifier'>[] = [
      {
        producer: '草稿模型',
        tokens: [{ text: '单格', state: 'draft' }],
      } as PrincipleTokenStreamProps,
      {
        context: '天气预报：今天多云，',
        verifier: '大模型',
        tokens: Array.from({ length: 5 }, (_, i) => ({
          text: `词${i + 1}`,
          state: i < 2 ? 'accepted' : i === 2 ? 'rejected' : i === 4 ? 'resampled' : 'draft',
          note: '注释',
        })),
      },
      {
        context: '较长上下文测试：十二个词自动两行排布',
        verifier: '大模型',
        tokens: Array.from({ length: 12 }, (_, i) => ({
          text: `T${i + 1}`,
          state: i < 8 ? 'accepted' : i === 8 ? 'rejected' : i === 11 ? 'resampled' : 'draft',
        })),
      },
    ];

    for (const vp of viewports) {
      const unit = Math.min(vp.width, vp.height) / 1080;
      for (const tc of tokenCases) {
        const lay = computeTokenStreamLayout(vp.width, vp.height, tc);
        const safeBottom = vp.height * vp.maxSafeBottomRatio;
        expect(lay.grid.safe.y + lay.grid.safe.height).toBeLessThanOrEqual(safeBottom + 0.5);
        assertInsideSafe(lay.header, lay.grid.safe, 'header');
        if (lay.contextBox) assertInsideSafe(lay.contextBox, lay.grid.safe, 'contextBox');
        assertInsideSafe(lay.producerBox, lay.grid.safe, 'producerBox');
        if (lay.verifierBox) assertInsideSafe(lay.verifierBox, lay.grid.safe, 'verifierBox');
        assertInsideSafe(lay.streamBox, lay.grid.safe, 'streamBox');
        lay.tokenBoxes.forEach((b, i) => assertInsideSafe(b, lay.grid.safe, `token[${i}]`));
        assertNoOverlap(lay.tokenBoxes);
        assertInsideSafe(lay.footerBox, lay.grid.safe, 'footerBox');

        // 1080p 短边折算字号下限：主标签/数值 >= 40px、次要说明 >= 28px、最小文字 >= 24px
        expect(lay.fontSizes.titlePx).toBeGreaterThanOrEqual(Math.round(40 * unit));
        expect(lay.fontSizes.primaryPx).toBeGreaterThanOrEqual(Math.round(40 * unit));
        expect(lay.fontSizes.secondaryPx).toBeGreaterThanOrEqual(Math.round(28 * unit));
        expect(lay.fontSizes.minPx).toBeGreaterThanOrEqual(Math.round(24 * unit));

        // 竖屏 9:16 主体纵向铺满 main 区（>= 95%），且多格序列卡片充分填充序列主舞台
        if (vp.height > vp.width) {
          const topY = lay.contextBox ? lay.contextBox.y : lay.producerBox.y;
          const bottomY = lay.footerBox.y + lay.footerBox.height;
          expect((bottomY - topY) / lay.grid.main.height).toBeGreaterThanOrEqual(0.95);
          if (tc.tokens.length >= 3) {
            const firstTk = lay.tokenBoxes[0];
            const lastTk = lay.tokenBoxes[lay.tokenBoxes.length - 1];
            expect(firstTk && lastTk).toBeTruthy();
            if (firstTk && lastTk) {
              const cardsSpan = lastTk.y + lastTk.height - firstTk.y;
              expect(cardsSpan / lay.streamBox.height).toBeGreaterThanOrEqual(0.8);
            }
          }
        }
      }
    }

    const formulaCases: Pick<PrincipleFormulaStageProps, 'lhs' | 'terms' | 'result'>[] = [
      {
        terms: [{ text: 'E = mc^2', note: '质能等价', tone: 'accent' }],
      },
      {
        lhs: 'P_{acc}(x) =',
        terms: [
          { text: 'min(1,', note: '上限 100%', tone: 'neutral' },
          { text: 'p(x)', note: '大模型目标概率', tone: 'positive' },
          { text: '÷ q(x))', note: '草稿提议概率', tone: 'accent' },
        ],
        result: '当 q=60%, p=30% 时接受概率为 50%',
      },
      {
        lhs: 'S(α, γ) =',
        terms: Array.from({ length: 8 }, (_, i) => ({
          text: `α^{${i + 1}}`,
          note: `第 ${i + 1} 项贡献`,
          tone: i % 2 === 0 ? 'accent' : 'positive',
        })),
        result: '期望单轮产出随 α 提升',
      },
    ];

    for (const vp of viewports) {
      const unit = Math.min(vp.width, vp.height) / 1080;
      for (const fc of formulaCases) {
        const lay = computeFormulaStageLayout(vp.width, vp.height, fc);
        const safeBottom = vp.height * vp.maxSafeBottomRatio;
        expect(lay.grid.safe.y + lay.grid.safe.height).toBeLessThanOrEqual(safeBottom + 0.5);
        assertInsideSafe(lay.header, lay.grid.safe, 'header');
        assertInsideSafe(lay.stageBox, lay.grid.safe, 'stageBox');
        if (lay.lhsBox) assertInsideSafe(lay.lhsBox, lay.grid.safe, 'lhsBox');
        lay.termBoxes.forEach((b, i) => assertInsideSafe(b, lay.grid.safe, `term[${i}]`));
        const activeNotes = lay.noteBoxes.filter((b): b is PrincipleRect => b !== null);
        activeNotes.forEach((b, i) => assertInsideSafe(b, lay.grid.safe, `note[${i}]`));
        assertNoOverlap(activeNotes);
        if (lay.resultBox) assertInsideSafe(lay.resultBox, lay.grid.safe, 'resultBox');
        // 1080p 横屏公式主体字号不小于 64px
        if (vp.width === 1920 && vp.height === 1080) {
          expect(lay.mainFontPx).toBeGreaterThanOrEqual(64);
        }
        // 1080p 短边折算字号下限：主标签/数值 >= 40px、次要说明 >= 28px、最小文字 >= 24px
        expect(lay.fontSizes.titlePx).toBeGreaterThanOrEqual(Math.round(40 * unit));
        expect(lay.fontSizes.primaryPx).toBeGreaterThanOrEqual(Math.round(40 * unit));
        expect(lay.fontSizes.secondaryPx).toBeGreaterThanOrEqual(Math.round(28 * unit));
        expect(lay.fontSizes.minPx).toBeGreaterThanOrEqual(Math.round(24 * unit));

        // 竖屏 9:16 主体纵向铺满 main 区（>= 95%），多公式项行高充分占满公式舞台
        if (vp.height > vp.width) {
          const topY = lay.lhsBox ? lay.lhsBox.y : lay.stageBox.y;
          const bottomY = lay.resultBox
            ? lay.resultBox.y + lay.resultBox.height
            : lay.stageBox.y + lay.stageBox.height;
          expect((bottomY - topY) / lay.grid.main.height).toBeGreaterThanOrEqual(0.95);
          if (fc.terms.length >= 2) {
            const firstTerm = lay.termBoxes[0];
            const lastTerm = lay.termBoxes[lay.termBoxes.length - 1];
            expect(firstTerm && lastTerm).toBeTruthy();
            if (firstTerm && lastTerm) {
              const rowsSpan = lastTerm.y + lastTerm.height - firstTerm.y;
              expect(rowsSpan / lay.stageBox.height).toBeGreaterThanOrEqual(0.78);
            }
          }
        }
      }
    }
  });

  it('propose_scene_template 工具对原理模板严格校验 props，非法参数被拒绝并返回中文字段报错', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lt-principle-tool-'));
    const work = coreDomain.create('原理模板工具测试', '16:9');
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
      // 缺必填字段 -> 被拒绝且不触发离屏试跑
      await expect(
        call({
          summary: '缺少字段测试',
          templateId: 'principle_token_stream',
          startTick: 0,
          props: { title: '只有标题' },
        }),
      ).rejects.toThrow(/原理模板 principle_token_stream 参数校验失败.*tokens.*producer/);

      // tokens 超过 12 个 -> 被拒绝
      await expect(
        call({
          summary: '超长数组测试',
          templateId: 'principle_token_stream',
          startTick: 0,
          props: {
            title: '超长数组',
            producer: '草稿模型',
            tokens: Array.from({ length: 13 }, (_, i) => ({ text: `t${i}`, state: 'draft' })),
          },
        }),
      ).rejects.toThrow(/tokens.*12/);

      // beats 非单调 -> 被拒绝
      await expect(
        call({
          summary: '非单调节拍测试',
          templateId: 'principle_formula_stage',
          startTick: 0,
          props: {
            title: '公式',
            terms: [{ text: 'x^2' }],
            beats: [1.5, 0.8],
          },
        }),
      ).rejects.toThrow(/beats\[1\].*单调不减/);

      expect(inspector.smokeRenderSurface).not.toHaveBeenCalled();

      // 合法调用成功生成待审修改卡
      const ok = VideoToolSchemas.propose_scene_template.output.parse(
        await call({
          summary: '插入投机解码公式舞台',
          templateId: 'principle_formula_stage',
          startTick: 0,
          props: {
            title: '接受概率公式',
            lhs: 'P_{acc}(x) =',
            terms: [{ text: 'min(1, p(x)/q(x))', note: '按比例保留草稿', tone: 'accent' }],
            beats: [0.2, 1.0, 2.0],
          },
        }),
      );
      expect(ok.card.status).toBe('pending');
      expect(ok.stagingPath).toMatch(/^scenes\/\.staging\/principle_formula_stage-/);
      expect(inspector.smokeRenderSurface).toHaveBeenCalledTimes(1);

      // 无 customProps 时 buildSceneTemplate 使用默认演示参数（用于左侧元素库一键插入）
      const defaultBuilt = buildSceneTemplate('principle_token_stream');
      expect(defaultBuilt.meta.category).toBe('principle');
      expect(Array.isArray(defaultBuilt.defaultProps.tokens)).toBe(true);
    } finally {
      queue.close();
      repo.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
