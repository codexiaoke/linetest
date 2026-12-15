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
  SceneBranches,
  type PrincipleFormulaStageProps,
  type PrincipleTokenStreamProps,
} from '@linetest/contracts';
import { transpileCustomSceneSource } from '../../../infra/media/custom-scene-compiler.js';
import { JobQueue } from '../../../infra/job-queue.js';
import { coreDomain } from '../../../infra/ports.js';
import {
  buildPrincipleTemplate,
  computeFormulaStageLayout,
  computeTokenStreamLayout,
  derivePrincipleTheme,
  formulaStageStepCount,
  parseMathRuns,
  PRINCIPLE_SUBTITLE_GAP_PX,
  PRINCIPLE_WRAP_NO_END_CHARS,
  PRINCIPLE_WRAP_NO_START_CHARS,
  principleBeatProgress,
  resolvePrincipleBeats,
  tokenStreamStepCount,
  wrapPrincipleTextLines,
  type PrincipleRect,
} from '../principle/principle-templates.js';
import { buildSceneTemplate } from '../stage/scene-templates.js';
import { SessionLog } from '../../work/storage/session-log.js';
import { videoTool } from '../../../agent/video-tools/video-tools.js';
import { WorkEditor } from '../../work/editor/work-editor.js';
import { WorkRepository } from '../../work/storage/work-repository.js';
import {
  assertInsideSafe,
  assertNoOverlap,
  createRecordingCanvas2D,
  DARK_THEME,
  LIGHT_THEME,
  renderCompiledPrincipleFrame,
  type MockDrawOp,
} from './principle-test-harness.js';

interface TestViewport {
  readonly aspectRatio: '16:9' | '9:16';
  readonly width: number;
  readonly height: number;
}

function assertTokenStreamViewport(
  vp: TestViewport,
  tc: Pick<PrincipleTokenStreamProps, 'context' | 'tokens' | 'verifier'>,
  maxSafeBottom: number,
) {
  const unit = Math.min(vp.width, vp.height) / 1080;
  const lay = computeTokenStreamLayout(vp.width, vp.height, tc);
  expect(lay.grid.safe.y + lay.grid.safe.height).toBeLessThanOrEqual(maxSafeBottom + 0.5);
  assertInsideSafe(lay.header, lay.grid.safe, 'header');
  if (lay.contextBox) assertInsideSafe(lay.contextBox, lay.grid.safe, 'contextBox');
  assertInsideSafe(lay.producerBox, lay.grid.safe, 'producerBox');
  if (lay.verifierBox) assertInsideSafe(lay.verifierBox, lay.grid.safe, 'verifierBox');
  assertInsideSafe(lay.streamBox, lay.grid.safe, 'streamBox');
  lay.tokenBoxes.forEach((b, i) => assertInsideSafe(b, lay.grid.safe, `token[${i}]`));
  assertNoOverlap(lay.tokenBoxes);
  assertInsideSafe(lay.footerBox, lay.grid.safe, 'footerBox');

  expect(lay.fontSizes.titlePx).toBeGreaterThanOrEqual(Math.round(40 * unit));
  expect(lay.fontSizes.primaryPx).toBeGreaterThanOrEqual(Math.round(40 * unit));
  expect(lay.fontSizes.secondaryPx).toBeGreaterThanOrEqual(Math.round(28 * unit));
  expect(lay.fontSizes.minPx).toBeGreaterThanOrEqual(Math.round(24 * unit));

  if (vp.height <= vp.width) return;
  const topY = lay.contextBox ? lay.contextBox.y : lay.producerBox.y;
  const bottomY = lay.footerBox.y + lay.footerBox.height;
  expect((bottomY - topY) / lay.grid.main.height).toBeGreaterThanOrEqual(0.95);
  if (tc.tokens.length < 3) return;
  const firstTk = lay.tokenBoxes[0];
  const lastTk = lay.tokenBoxes[lay.tokenBoxes.length - 1];
  expect(firstTk && lastTk).toBeTruthy();
  if (firstTk && lastTk) {
    expect((lastTk.y + lastTk.height - firstTk.y) / lay.streamBox.height).toBeGreaterThanOrEqual(
      0.8,
    );
  }
}

function assertFormulaStageViewport(
  vp: TestViewport,
  fc: Pick<PrincipleFormulaStageProps, 'lhs' | 'terms' | 'result'>,
  maxSafeBottom: number,
) {
  const unit = Math.min(vp.width, vp.height) / 1080;
  const lay = computeFormulaStageLayout(vp.width, vp.height, fc);
  expect(lay.grid.safe.y + lay.grid.safe.height).toBeLessThanOrEqual(maxSafeBottom + 0.5);
  assertInsideSafe(lay.header, lay.grid.safe, 'header');
  assertInsideSafe(lay.stageBox, lay.grid.safe, 'stageBox');
  if (lay.lhsBox) assertInsideSafe(lay.lhsBox, lay.grid.safe, 'lhsBox');
  lay.termBoxes.forEach((b, i) => assertInsideSafe(b, lay.grid.safe, `term[${i}]`));
  const activeNotes = lay.noteBoxes.filter((b): b is PrincipleRect => b !== null);
  activeNotes.forEach((b, i) => assertInsideSafe(b, lay.grid.safe, `note[${i}]`));
  assertNoOverlap(activeNotes);
  if (lay.resultBox) assertInsideSafe(lay.resultBox, lay.grid.safe, 'resultBox');
  if (vp.width === 1920 && vp.height === 1080) expect(lay.mainFontPx).toBeGreaterThanOrEqual(64);

  expect(lay.fontSizes.titlePx).toBeGreaterThanOrEqual(Math.round(40 * unit));
  expect(lay.fontSizes.primaryPx).toBeGreaterThanOrEqual(Math.round(40 * unit));
  expect(lay.fontSizes.secondaryPx).toBeGreaterThanOrEqual(Math.round(28 * unit));
  expect(lay.fontSizes.minPx).toBeGreaterThanOrEqual(Math.round(24 * unit));

  if (vp.height <= vp.width) return;
  const topY = lay.lhsBox ? lay.lhsBox.y : lay.stageBox.y;
  const bottomY = lay.resultBox
    ? lay.resultBox.y + lay.resultBox.height
    : lay.stageBox.y + lay.stageBox.height;
  expect((bottomY - topY) / lay.grid.main.height).toBeGreaterThanOrEqual(0.95);
  if (fc.terms.length < 2) return;
  const firstTerm = lay.termBoxes[0];
  const lastTerm = lay.termBoxes[lay.termBoxes.length - 1];
  expect(firstTerm && lastTerm).toBeTruthy();
  if (firstTerm && lastTerm) {
    expect(
      (lastTerm.y + lastTerm.height - firstTerm.y) / lay.stageBox.height,
    ).toBeGreaterThanOrEqual(0.78);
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
    const schedule = { beats, stepCount: beats.length, durationSec: dur };
    for (let i = 0; i < beats.length; i++) {
      const beat = beats[i] ?? 0;
      expect(principleBeatProgress(beat - 0.05, i, schedule)).toBe(0);
      expect(principleBeatProgress(beat + 0.12, i, schedule)).toBeGreaterThan(0);
      expect(principleBeatProgress(beat + 0.6, i, schedule)).toBe(1);
    }

    const even = resolvePrincipleBeats(undefined, 4, 10);
    expect(even).toHaveLength(4);
    const [b0 = 0, b1 = 0, b2 = 0, b3 = 0] = even;
    expect(b1 - b0).toBeCloseTo(b2 - b1, 6);
    expect(b2 - b1).toBeCloseTo(b3 - b2, 6);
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
          const first = renderCompiledPrincipleFrame(id, props, {
            width: 1920,
            height: 1080,
            localFrame: f,
            totalFrames: 210,
            theme,
          });
          const second = renderCompiledPrincipleFrame(id, props, {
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
          const jumped = renderCompiledPrincipleFrame(id, props, {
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

    const beforeT0 = renderCompiledPrincipleFrame('principle_token_stream', tokenProps, {
      width: 1920,
      height: 1080,
      localFrame: 15,
      totalFrames: 240,
    });
    expect(beforeT0.texts).not.toContain('词甲');
    expect(beforeT0.texts).not.toContain('词乙');

    const afterT0 = renderCompiledPrincipleFrame('principle_token_stream', tokenProps, {
      width: 1920,
      height: 1080,
      localFrame: 45,
      totalFrames: 240,
    });
    expect(afterT0.texts).toContain('词甲');
    expect(afterT0.texts).not.toContain('词乙');
    expect(afterT0.texts.some((t) => t.includes('通过 1 个 + 补 1 个'))).toBe(false);

    const afterSummary = renderCompiledPrincipleFrame('principle_token_stream', tokenProps, {
      width: 1920,
      height: 1080,
      localFrame: 204,
      totalFrames: 240,
    });
    expect(afterSummary.texts).toContain('通过 1 个 + 补 1 个');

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

    const beforeTitle = renderCompiledPrincipleFrame('principle_formula_stage', formulaProps, {
      width: 1920,
      height: 1080,
      localFrame: 6,
      totalFrames: 180,
    });
    expect(beforeTitle.texts).not.toContain('阶乘公式');

    const afterLhs = renderCompiledPrincipleFrame('principle_formula_stage', formulaProps, {
      width: 1920,
      height: 1080,
      localFrame: 60,
      totalFrames: 180,
    });
    expect(afterLhs.texts).toContain('阶乘公式');
    expect(afterLhs.texts).toContain('F');
    expect(afterLhs.texts).not.toContain('二次项');

    const afterResult = renderCompiledPrincipleFrame('principle_formula_stage', formulaProps, {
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
      for (const ch of str) w += (ch.codePointAt(0) ?? 0) >= 0x2e80 ? 28 : 16;
      return w;
    };

    expect(wrapPrincipleTextLines('', 200, measure)).toEqual([]);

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
        lines.forEach((line, idx) => {
          const chars = Array.from(line);
          expect(chars.length).toBeGreaterThan(0);
          if (idx > 0) {
            expect(PRINCIPLE_WRAP_NO_START_CHARS.includes(chars[0] ?? '')).toBe(false);
          }
          if (idx < lines.length - 1) {
            expect(PRINCIPLE_WRAP_NO_END_CHARS.includes(chars[chars.length - 1] ?? '')).toBe(false);
          }
        });
        const joined = lines.join('|');
        for (const atom of ['14', 'p(x)', 'q(x)', '100%']) {
          if (text.includes(atom)) expect(joined).toContain(atom);
        }
      }
    }

    const numLines = wrapPrincipleTextLines('这是第14步测试', 28 * 3 + 16, measure);
    expect(numLines.some((l) => l.includes('14'))).toBe(true);
    expect(numLines.some((l) => l.endsWith('1'))).toBe(false);

    const exprLines = wrapPrincipleTextLines('目标函数p(x)对比', 28 * 4 + 32, measure);
    expect(exprLines.some((l) => l.includes('p(x)'))).toBe(true);

    const longAtom = 'SuperLongToken1234567890';
    const splitLong = wrapPrincipleTextLines(longAtom, 16 * 6, measure);
    expect(splitLong.length).toBeGreaterThan(2);
    expect(splitLong.join('')).toBe(longAtom);
    splitLong.forEach((line) => expect(measure(line)).toBeLessThanOrEqual(16 * 6));

    const singleCjk = wrapPrincipleTextLines('你好，世界', 28, measure);
    expect(singleCjk.join('')).toBe('你好，世界');
    expect(singleCjk.length).toBeGreaterThanOrEqual(4);
    expect(wrapPrincipleTextLines('14ab', 16, measure)).toEqual(['1', '4', 'a', 'b']);

    const rendered = renderCompiledPrincipleFrame(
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
    noteLines.forEach((line, idx) => {
      const chars = Array.from(line);
      expect(PRINCIPLE_WRAP_NO_START_CHARS.includes(chars[0] ?? '')).toBe(false);
      if (idx < noteLines.length - 1) {
        expect(PRINCIPLE_WRAP_NO_END_CHARS.includes(chars[chars.length - 1] ?? '')).toBe(false);
      }
    });
  });

  it('16:9 与 9:16 布局：两个模板关键元素均在安全区内且绝不侵入底部字幕区，竖屏纵向铺满主区且字号达标', () => {
    const viewports: readonly TestViewport[] = [
      { aspectRatio: '16:9', width: 1920, height: 1080 },
      { aspectRatio: '16:9', width: 1280, height: 720 },
      { aspectRatio: '9:16', width: 1080, height: 1920 },
    ];

    const tokenCases: Pick<PrincipleTokenStreamProps, 'context' | 'tokens' | 'verifier'>[] = [
      { tokens: [{ text: '单格', state: 'draft' }] },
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

    const formulaCases: Pick<PrincipleFormulaStageProps, 'lhs' | 'terms' | 'result'>[] = [
      { terms: [{ text: 'E = mc^2', note: '质能等价', tone: 'accent' }] },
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
      const subBounds = computeSubtitleOccupiedBounds({
        aspectRatio: vp.aspectRatio,
        widthPx: vp.width,
        heightPx: vp.height,
      });
      const maxSafeBottom = subBounds.topPx - PRINCIPLE_SUBTITLE_GAP_PX * unit;
      for (const tc of tokenCases) assertTokenStreamViewport(vp, tc, maxSafeBottom);
      for (const fc of formulaCases) assertFormulaStageViewport(vp, fc, maxSafeBottom);
    }
  });

  it('propose_scene(template) 工具对原理模板严格校验 props，非法参数被拒绝并返回中文字段报错', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lt-principle-tool-'));
    const work = coreDomain.create('原理模板工具测试', '16:9');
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
          summary: '缺少字段测试',
          templateId: 'principle_token_stream',
          startTick: 0,
          props: { title: '只有标题' },
        }),
      ).rejects.toThrow(/原理模板 principle_token_stream 参数校验失败.*tokens.*producer/);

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

      await expect(
        call({
          summary: '非单调节拍测试',
          templateId: 'principle_formula_stage',
          startTick: 0,
          props: { title: '公式', terms: [{ text: 'x^2' }], beats: [1.5, 0.8] },
        }),
      ).rejects.toThrow(/beats\[1\].*单调不减/);

      expect(inspector.smokeRenderSurface).not.toHaveBeenCalled();

      const ok = SceneBranches.template.output.parse(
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

      const defaultBuilt = buildSceneTemplate('principle_token_stream');
      expect(defaultBuilt.meta.category).toBe('principle');
      expect(Array.isArray(defaultBuilt.defaultProps.tokens)).toBe(true);
    } finally {
      queue.close();
      repo.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('公式舞台：竖屏 5 项说明卡字号不低于 28px@1080p，且上标与底数间距经真实字形收紧', () => {
    const fiveTerms: PrincipleFormulaStageProps = {
      title: '四格草稿，每轮平均写几个词元？',
      lhs: 'E[N] =',
      terms: [
        { text: '1', note: '保底写一个', tone: 'neutral' },
        { text: '+ α', note: '第一格通过', tone: 'accent' },
        { text: '+ α^2', note: '前两格都通过', tone: 'accent' },
        { text: '+ α^3', note: '前三格都通过', tone: 'accent' },
        { text: '+ α^4', note: '四格全通过', tone: 'positive' },
      ],
    };
    expect(
      computeFormulaStageLayout(1080, 1920, fiveTerms).fontSizes.secondaryPx,
    ).toBeGreaterThanOrEqual(28);

    const built = buildPrincipleTemplate('principle_formula_stage', fiveTerms);
    const transpiled = transpileCustomSceneSource(built.code, 'scenes/formula_5.ts', 'canvas2d');
    const mod = compileCustomSceneModule(transpiled, 'canvas2d');

    const runWithMetrics = (actualRightScale: number | null) => {
      const recorder = createRecordingCanvas2D();
      const origMeasure = recorder.ctx2d.measureText;
      recorder.ctx2d.measureText = (str: string) => {
        const base = origMeasure(str);
        if (actualRightScale === null) return base;
        return {
          width: base.width,
          actualBoundingBoxRight: base.width * actualRightScale,
        } as { width: number };
      };
      mod.renderFrame({
        ctx2d: recorder.ctx2d,
        clear: () => {},
        drawIcon: () => {},
        icons: [],
        frameIndex: 240,
        localFrame: 240,
        totalFrames: 300,
        progress: 0.8,
        timeSec: 8,
        width: 1080,
        height: 1920,
        fps: { numerator: 30, denominator: 1 },
        theme: DARK_THEME,
        props: built.defaultProps,
        motion: MOTION_TOOLKIT,
        rand: createDeterministicRng('formula-5'),
        assets: {},
      });
      return recorder.ops;
    };

    const opsTight = runWithMetrics(0.68);
    const opsLoose = runWithMetrics(1.0);
    const noteDraw = opsTight.find((op) => op.op === 'fillText' && op.args[0] === '保底写一个');
    expect(noteDraw).toBeDefined();
    const noteFontMatch = String(noteDraw?.state?.font ?? '').match(/(\d+(?:\.\d+)?)px/);
    expect(Number(noteFontMatch?.[1] ?? 0)).toBeGreaterThanOrEqual(28);

    const findSupGap = (ops: readonly MockDrawOp[]) => {
      for (let i = 0; i < ops.length - 1; i++) {
        if (
          ops[i]?.op === 'fillText' &&
          ops[i]?.args[0] === '+ α' &&
          ops[i + 1]?.op === 'fillText' &&
          ops[i + 1]?.args[0] === '2'
        ) {
          return Number(ops[i + 1]?.args[1]) - Number(ops[i]?.args[1]);
        }
      }
      return -1;
    };
    const tightGap = findSupGap(opsTight);
    const looseGap = findSupGap(opsLoose);
    expect(tightGap).toBeGreaterThan(0);
    expect(looseGap).toBeGreaterThan(tightGap);
  });
});
