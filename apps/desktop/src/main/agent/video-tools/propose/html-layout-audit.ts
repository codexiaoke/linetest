import type { HtmlLayout, RationalFps } from '@linetest/contracts';
import type { HtmlSceneDiagnostic } from '@linetest/scene-runtime';

const TOP_EDGE_MARGIN_PX = 20;
const SIDE_EDGE_MARGIN_PX = 24;
const PORTRAIT_MIN_UI_WIDTH_RATIO = 0.6;
const PORTRAIT_MIN_UI_HEIGHT_RATIO = 0.55;

export interface SampleViewport {
  readonly widthPx: number;
  readonly heightPx: number;
}

export interface SampleLayoutStats {
  openingMeasured: boolean;
  openingVisibleCount: number;
  laterMaxVisibleCount: number;
  edgeReported: boolean;
  maxInteractiveNodes: number;
  maxContentWidthRatio: number;
  maxContentHeightRatio: number;
}

export function createSampleLayoutStats(): SampleLayoutStats {
  return {
    openingMeasured: false,
    openingVisibleCount: 0,
    laterMaxVisibleCount: 0,
    edgeReported: false,
    maxInteractiveNodes: 0,
    maxContentWidthRatio: 0,
    maxContentHeightRatio: 0,
  };
}

function visibleTextLines(layout: HtmlLayout, viewport: SampleViewport) {
  return (layout.textBoxes ?? []).filter(
    (line) =>
      line.width >= 8 &&
      line.height >= 8 &&
      line.x + line.width > 0 &&
      line.y + line.height > 0 &&
      line.x < viewport.widthPx &&
      line.y < viewport.heightPx,
  );
}

/** 提案期检查顶部与左右边沿过近的在画文字，帮助导演首版即留足呼吸边距，减少返修抽帧。 */
function edgeCrowdingDiagnostic(
  lines: ReturnType<typeof visibleTextLines>,
  timeSec: number,
  viewport: SampleViewport,
): HtmlSceneDiagnostic | undefined {
  let worst: { selector: string; side: string; gap: number } | undefined;
  for (const line of lines) {
    const checks: Array<[string, number, number]> = [
      ['顶边', line.y, TOP_EDGE_MARGIN_PX],
      ['左边', line.x, SIDE_EDGE_MARGIN_PX],
      ['右边', viewport.widthPx - (line.x + line.width), SIDE_EDGE_MARGIN_PX],
    ];
    for (const [side, gap, limit] of checks) {
      if (gap < 0 || gap >= limit) continue;
      if (!worst || gap < worst.gap) worst = { selector: line.selector, side, gap };
    }
  }
  if (!worst) return undefined;
  return {
    code: 'edge_crowded',
    message: `片段 ${Number(timeSec.toFixed(3))} 秒，「${worst.selector}」距画布${worst.side}仅 ${Math.round(worst.gap)}px，建议四周留出至少 40px 呼吸边距`,
  };
}

function updateContentEnvelope(
  stats: SampleLayoutStats,
  lines: ReturnType<typeof visibleTextLines>,
  nodes: HtmlLayout['nodes'],
  viewport: SampleViewport,
): void {
  if (nodes.length > stats.maxInteractiveNodes) stats.maxInteractiveNodes = nodes.length;
  const boxes = [...lines, ...nodes].filter((b) => b.width > 0 && b.height > 0);
  if (boxes.length < 2) return;
  let minX = viewport.widthPx;
  let minY = viewport.heightPx;
  let maxX = 0;
  let maxY = 0;
  for (const b of boxes) {
    minX = Math.min(minX, Math.max(0, b.x));
    minY = Math.min(minY, Math.max(0, b.y));
    maxX = Math.max(maxX, Math.min(viewport.widthPx, b.x + b.width));
    maxY = Math.max(maxY, Math.min(viewport.heightPx, b.y + b.height));
  }
  const widthRatio = Math.max(0, maxX - minX) / Math.max(1, viewport.widthPx);
  const heightRatio = Math.max(0, maxY - minY) / Math.max(1, viewport.heightPx);
  if (widthRatio > stats.maxContentWidthRatio) stats.maxContentWidthRatio = widthRatio;
  if (heightRatio > stats.maxContentHeightRatio) stats.maxContentHeightRatio = heightRatio;
}

/** 采样期累计可见文本与交互主体包络，供首帧空屏、贴边拥挤与竖屏小壳过空审计使用。 */
export function observeSampleLayout(
  stats: SampleLayoutStats,
  measured: HtmlLayout,
  input: {
    readonly localFrame: number;
    readonly fps: RationalFps;
    readonly viewport: SampleViewport;
    readonly hasOutOfBounds: boolean;
    readonly hasScrolls: boolean;
    readonly diagnostics: Map<string, HtmlSceneDiagnostic>;
  },
): void {
  const lines = visibleTextLines(measured, input.viewport);
  if (input.localFrame === 0) {
    stats.openingMeasured = true;
    stats.openingVisibleCount = lines.length;
  } else if (lines.length > stats.laterMaxVisibleCount) {
    stats.laterMaxVisibleCount = lines.length;
  }
  updateContentEnvelope(stats, lines, measured.nodes, input.viewport);
  if (stats.edgeReported || input.hasOutOfBounds || input.hasScrolls) return;
  const edge = edgeCrowdingDiagnostic(
    lines,
    (input.localFrame * input.fps.denominator) / input.fps.numerator,
    input.viewport,
  );
  if (edge) {
    stats.edgeReported = true;
    input.diagnostics.set(edge.code, edge);
  }
}

/** 所有采样帧跑完后汇总整段构图建议（首帧空屏、竖屏交互界面主体偏小等）。 */
export function finalizeSampleLayoutDiagnostics(
  stats: SampleLayoutStats,
  input: {
    readonly totalFrames: number;
    readonly viewport: SampleViewport;
    readonly diagnostics: Map<string, HtmlSceneDiagnostic>;
  },
): void {
  const { totalFrames, viewport, diagnostics } = input;
  if (
    totalFrames > 1 &&
    stats.openingMeasured &&
    stats.openingVisibleCount === 0 &&
    stats.laterMaxVisibleCount >= 2
  ) {
    diagnostics.set('empty_opening', {
      code: 'empty_opening',
      message: '片段 0 秒尚未出现可见文字主体，建议开场即呈现标题或卡片骨架，避免首帧空屏等待',
    });
  }
  const portrait = viewport.heightPx > viewport.widthPx;
  if (
    portrait &&
    stats.maxInteractiveNodes >= 2 &&
    stats.maxContentWidthRatio > 0 &&
    stats.maxContentWidthRatio < PORTRAIT_MIN_UI_WIDTH_RATIO &&
    stats.maxContentHeightRatio < PORTRAIT_MIN_UI_HEIGHT_RATIO
  ) {
    diagnostics.set('sparse_frame', {
      code: 'sparse_frame',
      message: `竖屏交互界面主体仅占画幅约 ${Math.round(stats.maxContentWidthRatio * 100)}%×${Math.round(stats.maxContentHeightRatio * 100)}%，留白偏空；建议放大手机或改用局部大特写卡片占满 82–90% 屏宽，并配合 camera 推近关键开关`,
    });
  }
}
