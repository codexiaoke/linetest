import {
  ClipSchema,
  ProjectedWorkSchema,
  TICKS_PER_SECOND,
  type Clip,
  type ClipPayload,
  type ResolvedTimeline,
  type TransitionSpec,
} from '@linetest/contracts';
import { composeFrame, prepareWorkScenes, type FrameViewport } from '../dist/index.js';

const FPS = { numerator: 30, denominator: 1 } as const;
const DURATION_SECONDS = 15 * 60;
const TOTAL_FRAMES = DURATION_SECONDS * FPS.numerator;
const MAIN_CLIP_COUNT = 60;
const CLIP_DURATION_SECONDS = DURATION_SECONDS / MAIN_CLIP_COUNT;
const CLIP_DURATION_TICKS = CLIP_DURATION_SECONDS * TICKS_PER_SECOND;
const SAMPLE_COUNT = 300;
const VIEWPORT: FrameViewport = {
  aspectRatio: '16:9',
  widthPx: 1920,
  heightPx: 1080,
};

function makeClip(id: string, payload: ClipPayload, startTick: number, endTick: number): Clip {
  return ClipSchema.parse({
    id,
    title: id,
    range: { startTick, endTick },
    takes: [{ id: 'a', label: '采用', payload }],
    activeTakeId: 'a',
  });
}

function makeMainPayload(index: number): ClipPayload {
  const variant = index % 5;
  switch (variant) {
    case 0:
      return {
        kind: 'primitive_scene',
        objects: [
          {
            kind: 'code_stepper',
            id: `code-${index}`,
            language: 'typescript',
            steps: [
              `function stage${index}(frame: number) {\n  return frame * 2;\n}`,
              `function stage${index}(frame: number) {\n  const tick = frame * 2000;\n  return tick;\n}`,
            ],
          },
          {
            kind: 'callout_card',
            id: `card-${index}`,
            title: `阶段 ${index + 1}`,
            body: '整数刻度与确定性抽帧管线说明。',
          },
        ],
        actions: [
          {
            id: `act-step-${index}`,
            targetId: `code-${index}`,
            kind: 'step',
            params: {},
            timing: { atTick: 240_000 },
            durationTicks: 60_000,
          },
        ],
      };
    case 1:
      return {
        kind: 'primitive_scene',
        objects: [
          {
            kind: 'diagram_graph',
            id: `graph-${index}`,
            nodes: [
              { id: 'in', label: '输入帧' },
              { id: 'prep', label: '准备固化' },
              { id: 'out', label: '统一合成' },
            ],
            edges: [
              { id: 'e1', from: 'in', to: 'prep', label: '快照' },
              { id: 'e2', from: 'prep', to: 'out', label: '纯函数' },
            ],
          },
        ],
        actions: [
          {
            id: `act-conn-${index}`,
            targetId: `graph-${index}`,
            kind: 'connect',
            params: { edgeId: 'e2' },
            timing: { atTick: 180_000 },
            durationTicks: 60_000,
          },
        ],
      };
    case 2:
      return {
        kind: 'primitive_scene',
        objects: [
          {
            kind: 'terminal_box',
            id: `term-${index}`,
            lines: [`$ pnpm bench:scene-runtime --shot ${index}`, 'prepare: ok', 'compose: 60fps'],
          },
          {
            kind: 'matrix_grid',
            id: `mat-${index}`,
            cells: [
              [index, index + 1, index + 2],
              [index + 3, index + 4, index + 5],
            ],
          },
        ],
        actions: [
          {
            id: `act-fill-${index}`,
            targetId: `mat-${index}`,
            kind: 'fill',
            params: { row: 0, column: 1 },
            timing: { atTick: 120_000 },
            durationTicks: 48_000,
          },
        ],
      };
    case 3:
      return {
        kind: 'primitive_scene',
        objects: [
          {
            kind: 'queue_track',
            id: `queue-${index}`,
            items: [
              { id: 'q1', label: `批次 ${index}-A` },
              { id: 'q2', label: `批次 ${index}-B` },
              { id: 'q3', label: `批次 ${index}-C` },
            ],
          },
          {
            kind: 'callout_card',
            id: `note-${index}`,
            title: `队列调度 ${index + 1}`,
            body: '预览与离屏导出共享同一帧求值逻辑。',
          },
        ],
        actions: [
          {
            id: `act-enq-${index}`,
            targetId: `queue-${index}`,
            kind: 'enqueue',
            params: { itemId: 'q3' },
            timing: { atTick: 180_000 },
            durationTicks: 48_000,
          },
        ],
      };
    default:
      return {
        kind: 'primitive_scene',
        objects: [
          {
            kind: 'math_formula',
            id: `math-${index}`,
            latex: `t_{${index}} = \\frac{f \\cdot 60000}{30}`,
          },
          {
            kind: 'callout_card',
            id: `sum-${index}`,
            title: `公式校验 ${index + 1}`,
            body: '有理数帧换算消除浮点累积误差。',
          },
        ],
        actions: [],
      };
  }
}

/** 构造 15 分钟、30fps、共 120 片段（60 主画原语 + 60 旁白字幕）及转场的纯合成基准作品。 */
function buildSyntheticLongWork() {
  const mainClips: Clip[] = [];
  const voiceClips: Clip[] = [];
  const transitions: TransitionSpec[] = [];
  const transitionKinds = ['fade', 'wipe', 'slide', 'dip_black'] as const;

  for (let i = 0; i < MAIN_CLIP_COUNT; i++) {
    const startTick = i * CLIP_DURATION_TICKS;
    const endTick = (i + 1) * CLIP_DURATION_TICKS;
    const mainId = `main-${String(i).padStart(3, '0')}`;
    const voiceId = `voice-${String(i).padStart(3, '0')}`;

    mainClips.push(makeClip(mainId, makeMainPayload(i), startTick, endTick));
    voiceClips.push(
      makeClip(
        voiceId,
        {
          kind: 'narration',
          text: `第 ${i + 1} 段演示**统一合成管线**与**零漂移抽帧**。`,
          words: [],
        },
        startTick,
        endTick,
      ),
    );

    if (i > 0 && i % 2 === 1) {
      const prevId = `main-${String(i - 1).padStart(3, '0')}`;
      const kind = transitionKinds[Math.floor(i / 2) % transitionKinds.length] ?? 'fade';
      transitions.push({
        id: `tr-${String(i).padStart(3, '0')}`,
        kind,
        durationTicks: 30_000,
        fromClipId: prevId,
        toClipId: mainId,
      });
    }
  }

  const work = ProjectedWorkSchema.parse({
    schemaVersion: 1,
    metadata: { id: 'bench-15min', title: '15 分钟长工程性能基线' },
    aspectRatio: '16:9',
    fps: FPS,
    visualTheme: {
      background: '#0f172a',
      foreground: '#f8fafc',
      accent: '#38bdf8',
      fontFamily: 'Synthetic Sans',
      subtitleStyle: 'cinema',
    },
    tracks: [
      { id: 'voice', title: '旁白字幕', kind: 'voice', clips: voiceClips },
      { id: 'main', title: '主画面', kind: 'main', clips: mainClips },
    ],
    transitions,
    annotations: [],
    assets: [],
  });

  const tickToFrame = (tick: number) =>
    tick === 0
      ? 0
      : Math.floor(((tick - 1) * FPS.numerator) / (TICKS_PER_SECOND * FPS.denominator)) + 1;

  const timeline: ResolvedTimeline = {
    clips: work.tracks.flatMap((t) =>
      t.clips.map((c) => ({
        trackId: t.id,
        clipId: c.id,
        range: c.range,
        startFrame: tickToFrame(c.range.startTick),
        endFrame: tickToFrame(c.range.endTick),
      })),
    ),
    unresolved: [],
  };

  return { work, timeline, clipCount: mainClips.length + voiceClips.length };
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[index] ?? 0;
}

async function main() {
  const { work, timeline, clipCount } = buildSyntheticLongWork();

  const prepStart = performance.now();
  const prepared = await prepareWorkScenes(work, timeline);
  const prepMs = performance.now() - prepStart;

  // 均匀抽样 300 帧，覆盖全片 0..26999 帧（含片段内部与转场边界）。
  const sampleFrames = Array.from({ length: SAMPLE_COUNT }, (_, i) =>
    Math.floor((i * (TOTAL_FRAMES - 1)) / (SAMPLE_COUNT - 1)),
  );

  // 预热 5 帧以稳定 JIT 编译，再统计 300 帧采样耗时。
  for (let i = 0; i < 5; i++) {
    composeFrame({
      prepared,
      frameIndex: sampleFrames[i] ?? 0,
      viewport: VIEWPORT,
      normalizeTimeMetadata: true,
    });
  }

  const durationsMs: number[] = [];
  let totalHtmlBytes = 0;
  for (const frameIndex of sampleFrames) {
    const start = performance.now();
    const composed = composeFrame({
      prepared,
      frameIndex,
      viewport: VIEWPORT,
      normalizeTimeMetadata: true,
    });
    durationsMs.push(performance.now() - start);
    totalHtmlBytes += composed.html.length;
  }

  const sorted = [...durationsMs].sort((a, b) => a - b);
  const medianMs = percentile(sorted, 0.5);
  const p95Ms = percentile(sorted, 0.95);
  const meanMs = durationsMs.reduce((sum, v) => sum + v, 0) / durationsMs.length;
  const estTotalByMeanSec = (meanMs * TOTAL_FRAMES) / 1000;
  const estTotalByMedianSec = (medianMs * TOTAL_FRAMES) / 1000;

  console.log('=== scene-runtime 长工程性能基线 ===');
  console.log(
    `工程规模: ${DURATION_SECONDS / 60} 分钟 · ${FPS.numerator}fps · ${TOTAL_FRAMES} 帧 · ${clipCount} 片段 · ${work.transitions.length} 转场`,
  );
  console.log(`prepareWorkScenes 耗时: ${prepMs.toFixed(2)} ms`);
  console.log(
    `composeFrame 单帧耗时 (${SAMPLE_COUNT} 帧抽样): 中位数 ${medianMs.toFixed(3)} ms | p95 ${p95Ms.toFixed(3)} ms | 均值 ${meanMs.toFixed(3)} ms`,
  );
  console.log(`平均单帧 HTML 长度: ${Math.round(totalHtmlBytes / SAMPLE_COUNT)} chars`);
  console.log(
    `全片逐帧求值总耗时估算 (${TOTAL_FRAMES} 帧): 按均值 ${estTotalByMeanSec.toFixed(2)} s (${(estTotalByMeanSec / 60).toFixed(2)} min) | 按中位数 ${estTotalByMedianSec.toFixed(2)} s`,
  );
}

await main();
