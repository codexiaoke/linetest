/**
 * `principle_formula_stage`（公式推演舞台）模板的默认参数、纯布局计算与渲染正文导出。
 */

import type { PrincipleFormulaStageProps } from '@linetest/contracts';
import {
  clampNum,
  computePrincipleLayout,
  parseMathRuns,
  type PrincipleFontSizes,
  type PrincipleLayoutGrid,
  type PrincipleRect,
} from './principle-template-base.js';
import formulaStageSource from './sources/formula-stage.tpl.js?raw';

/** `principle_formula_stage` 模板布局计算结果（供渲染和单元测试共用）。 */
export interface FormulaStageLayout {
  readonly grid: PrincipleLayoutGrid;
  readonly header: PrincipleRect;
  readonly stageBox: PrincipleRect;
  readonly mainFontPx: number;
  readonly lhsBox: PrincipleRect | null;
  readonly termBoxes: readonly PrincipleRect[];
  readonly noteBoxes: readonly (PrincipleRect | null)[];
  readonly resultBox: PrincipleRect | null;
  readonly fontSizes: PrincipleFontSizes;
}

/** `principle_formula_stage` 默认演示参数。 */
export const FORMULA_STAGE_DEFAULT_PROPS: PrincipleFormulaStageProps = {
  title: '投机解码的接受概率',
  lhs: 'P_{acc}(x) =',
  terms: [
    { text: 'min(1,', note: '接受概率上限为 100%，不会溢出', tone: 'neutral' },
    { text: 'p(x)', note: '大模型给出的目标分布概率', tone: 'positive' },
    { text: '÷ q(x))', note: '草稿模型的提议分布概率', tone: 'accent' },
  ],
  result: '当 q(x) = 60%, p(x) = 30% 时，P_{acc} = 50%',
};

/** `principle_formula_stage` 的 Canvas 2D 纯帧渲染正文。 */
export const FORMULA_STAGE_TEMPLATE_BODY = formulaStageSource;

/** 返回 `principle_formula_stage` 的规范节拍步数：标题 1 + 可选 lhs + N 个公式项 + 可选 result。 */
export function formulaStageStepCount(
  props: Pick<PrincipleFormulaStageProps, 'lhs' | 'terms' | 'result'>,
): number {
  return 1 + (props.lhs ? 1 : 0) + props.terms.length + (props.result ? 1 : 0);
}

function estimateMathTextEm(text: string): number {
  const runs = parseMathRuns(text);
  let em = 0;
  const charEm = (s: string) => {
    let w = 0;
    for (const ch of s) {
      const code = ch.codePointAt(0) ?? 0;
      if (code >= 0x2e80) w += 1.02;
      else if (ch === ' ') w += 0.32;
      else w += 0.6;
    }
    return w;
  };
  for (const run of runs) {
    if (run.kind === 'text') em += charEm(run.value);
    else em += Math.max(charEm(run.sup ?? ''), charEm(run.sub ?? '')) * 0.64;
  }
  return Math.max(0.8, em);
}

function computePortraitFormulaStage(
  grid: PrincipleLayoutGrid,
  props: Pick<PrincipleFormulaStageProps, 'lhs' | 'terms' | 'result'>,
): FormulaStageLayout {
  const { main, unit } = grid;
  const terms = props.terms;
  const n = Math.max(1, terms.length);
  const gapY = Math.round(18 * unit);
  const resultH = props.result ? Math.round(132 * unit) : 0;
  const resultBox: PrincipleRect | null = props.result
    ? { x: main.x, y: main.y + main.height - resultH, width: main.width, height: resultH }
    : null;
  const lhsBox: PrincipleRect | null = props.lhs
    ? { x: main.x, y: main.y, width: main.width, height: Math.round(112 * unit) }
    : null;

  const listTop = lhsBox ? lhsBox.y + lhsBox.height + gapY : main.y;
  const listBottom = resultBox ? resultBox.y - gapY : main.y + main.height;
  const stageBox: PrincipleRect = {
    x: main.x,
    y: listTop,
    width: main.width,
    height: Math.max(180 * unit, listBottom - listTop),
  };

  const stagePadX = Math.round(20 * unit);
  const stagePadY = Math.round(18 * unit);
  const innerX = stageBox.x + stagePadX;
  const innerW = stageBox.width - stagePadX * 2;
  const innerH = Math.max(120 * unit, stageBox.height - stagePadY * 2);

  const rowGap = Math.round((n >= 6 ? 12 : 16) * unit);
  const maxRowH = Math.round((n === 1 ? 480 : n === 2 ? 320 : 260) * unit);
  const rowH = Math.min(maxRowH, Math.max(56 * unit, (innerH - rowGap * (n - 1)) / n));
  const totalH = n * rowH + (n - 1) * rowGap;
  const startY = stageBox.y + stagePadY + Math.max(0, (innerH - totalH) / 2);

  const mainFontPx = Math.round(clampNum(rowH * 0.44, 42 * unit, 66 * unit));
  const termBoxes: PrincipleRect[] = [];
  const noteBoxes: (PrincipleRect | null)[] = [];

  for (let i = 0; i < n; i++) {
    const y = startY + i * (rowH + rowGap);
    if (terms[i]?.note) {
      const termW = Math.round(innerW * 0.43);
      const gapX = Math.round(22 * unit);
      termBoxes.push({ x: innerX, y, width: termW, height: rowH });
      noteBoxes.push({ x: innerX + termW + gapX, y, width: innerW - termW - gapX, height: rowH });
    } else {
      termBoxes.push({ x: innerX, y, width: innerW, height: rowH });
      noteBoxes.push(null);
    }
  }

  return {
    grid,
    header: grid.header,
    stageBox,
    mainFontPx,
    lhsBox,
    termBoxes,
    noteBoxes,
    resultBox,
    fontSizes: {
      titlePx: Math.round(46 * unit),
      primaryPx: mainFontPx,
      secondaryPx: Math.round((n <= 4 ? 34 : n <= 5 ? 30 : 28) * unit),
      minPx: Math.round(24 * unit),
    },
  };
}

interface FormulaRowEntry {
  readonly isLhs: boolean;
  readonly index: number;
  readonly width: number;
}

function resolveLandscapeFormulaFontAndWidths(
  props: Pick<PrincipleFormulaStageProps, 'lhs' | 'terms'>,
  innerW: number,
  unit: number,
) {
  const n = Math.max(1, props.terms.length);
  const minFont = Math.round(64 * unit);
  const chipPadX = Math.round(26 * unit);
  const chipGap = Math.round(18 * unit);
  const lhsEm = props.lhs ? estimateMathTextEm(props.lhs) : 0;
  const termEms = props.terms.map((t) => estimateMathTextEm(t.text));
  const computeWidths = (fs: number) => ({
    lhsW: props.lhs ? Math.max(fs * 1.4, lhsEm * fs + chipPadX * 0.8) : 0,
    tWs: termEms.map((em) => Math.max(fs * 1.5, em * fs + chipPadX * 2)),
  });

  let mainFontPx = Math.round((n <= 4 ? 74 : 68) * unit);
  let { lhsW, tWs } = computeWidths(mainFontPx);
  const totalSingleW =
    (lhsW > 0 ? lhsW + chipGap : 0) +
    tWs.reduce((sum, w) => sum + w, 0) +
    Math.max(0, n - 1) * chipGap;
  if (totalSingleW > innerW) {
    const scaled = Math.floor(mainFontPx * (innerW / totalSingleW));
    mainFontPx = Math.max(minFont, scaled);
    ({ lhsW, tWs } = computeWidths(mainFontPx));
  }
  return { mainFontPx, lhsW, tWs, chipGap };
}

function packEntriesIntoRows(
  entries: readonly FormulaRowEntry[],
  innerW: number,
  chipGap: number,
): FormulaRowEntry[][] {
  const rows: FormulaRowEntry[][] = [];
  let curRow: FormulaRowEntry[] = [];
  let curW = 0;
  for (const entry of entries) {
    const addW = curRow.length === 0 ? entry.width : chipGap + entry.width;
    if (curRow.length > 0 && curW + addW > innerW) {
      rows.push(curRow);
      curRow = [entry];
      curW = entry.width;
    } else {
      curRow.push(entry);
      curW += addW;
    }
  }
  if (curRow.length > 0) rows.push(curRow);
  return rows;
}

function placeLandscapeFormulaRows(
  stageBox: PrincipleRect,
  rows: readonly (readonly FormulaRowEntry[])[],
  termCount: number,
  sizing: {
    readonly innerW: number;
    readonly mainFontPx: number;
    readonly chipGap: number;
    readonly unit: number;
  },
) {
  const { innerW, mainFontPx, chipGap, unit } = sizing;
  const chipH = Math.min(
    Math.round(mainFontPx * 1.62),
    Math.max(
      Math.round(mainFontPx * 1.25),
      Math.floor(
        (stageBox.height - Math.round(28 * unit) - (rows.length - 1) * Math.round(18 * unit)) /
          rows.length,
      ),
    ),
  );
  const rowGapY = rows.length > 1 ? Math.round(18 * unit) : 0;
  const totalRowsH = rows.length * chipH + (rows.length - 1) * rowGapY;
  const rowsTop = stageBox.y + Math.max(Math.round(12 * unit), (stageBox.height - totalRowsH) / 2);

  let lhsBox: PrincipleRect | null = null;
  const termBoxes: PrincipleRect[] = new Array<PrincipleRect>(termCount);
  rows.forEach((row, rIdx) => {
    const rawRowW = row.reduce((s, e) => s + e.width, 0) + Math.max(0, row.length - 1) * chipGap;
    const compress = rawRowW > innerW ? innerW / rawRowW : 1;
    const effGap = chipGap * compress;
    let cursorX = stageBox.x + (stageBox.width - rawRowW * compress) / 2;
    const y = rowsTop + rIdx * (chipH + rowGapY);
    for (const entry of row) {
      const w = entry.width * compress;
      const rect: PrincipleRect = { x: cursorX, y, width: w, height: chipH };
      if (entry.isLhs) lhsBox = rect;
      else termBoxes[entry.index] = rect;
      cursorX += w + effGap;
    }
  });
  return { lhsBox, termBoxes };
}

function layoutLandscapeNotes(
  main: PrincipleRect,
  stageBox: PrincipleRect,
  terms: PrincipleFormulaStageProps['terms'],
  metrics: { readonly leaderH: number; readonly noteH: number; readonly unit: number },
): (PrincipleRect | null)[] {
  const n = Math.max(1, terms.length);
  const noteBoxes: (PrincipleRect | null)[] = new Array<PrincipleRect | null>(n).fill(null);
  const notedIndices = terms.map((t, i) => (t.note ? i : -1)).filter((i) => i >= 0);
  if (notedIndices.length === 0) return noteBoxes;
  const noteTop = stageBox.y + stageBox.height + metrics.leaderH;
  const noteGap = Math.round(20 * metrics.unit);
  const colW = Math.min(
    Math.round(420 * metrics.unit),
    (main.width - noteGap * (notedIndices.length - 1)) / notedIndices.length,
  );
  const totalNoteW = notedIndices.length * colW + (notedIndices.length - 1) * noteGap;
  const noteStartX = main.x + (main.width - totalNoteW) / 2;
  notedIndices.forEach((termIdx, posIdx) => {
    noteBoxes[termIdx] = {
      x: noteStartX + posIdx * (colW + noteGap),
      y: noteTop,
      width: colW,
      height: metrics.noteH,
    };
  });
  return noteBoxes;
}

function computeLandscapeFormulaStage(
  grid: PrincipleLayoutGrid,
  props: Pick<PrincipleFormulaStageProps, 'lhs' | 'terms' | 'result'>,
): FormulaStageLayout {
  const { main, unit } = grid;
  const n = Math.max(1, props.terms.length);
  const hasNotes = props.terms.some((t) => Boolean(t.note));
  const resultH = props.result ? Math.round(104 * unit) : 0;
  const resultGap = props.result ? Math.round(22 * unit) : 0;
  const resultBox: PrincipleRect | null = props.result
    ? { x: main.x, y: main.y + main.height - resultH, width: main.width, height: resultH }
    : null;

  const availH = (resultBox ? resultBox.y - resultGap : main.y + main.height) - main.y;
  const noteH = hasNotes ? Math.round(146 * unit) : 0;
  const leaderH = hasNotes ? Math.round(58 * unit) : 0;
  const stageH = hasNotes
    ? Math.max(180 * unit, availH - noteH - leaderH)
    : Math.max(240 * unit, availH);
  const stageBox: PrincipleRect = { x: main.x, y: main.y, width: main.width, height: stageH };

  const innerW = stageBox.width - Math.round(32 * unit) * 2;
  const { mainFontPx, lhsW, tWs, chipGap } = resolveLandscapeFormulaFontAndWidths(
    props,
    innerW,
    unit,
  );
  const entries: FormulaRowEntry[] = [];
  if (props.lhs) entries.push({ isLhs: true, index: -1, width: Math.min(lhsW, innerW) });
  tWs.forEach((w, idx) => entries.push({ isLhs: false, index: idx, width: Math.min(w, innerW) }));

  const rows = packEntriesIntoRows(entries, innerW, chipGap);
  const { lhsBox, termBoxes } = placeLandscapeFormulaRows(stageBox, rows, n, {
    innerW,
    mainFontPx,
    chipGap,
    unit,
  });
  const noteBoxes = layoutLandscapeNotes(main, stageBox, props.terms, { leaderH, noteH, unit });

  return {
    grid,
    header: grid.header,
    stageBox,
    mainFontPx,
    lhsBox,
    termBoxes,
    noteBoxes,
    resultBox,
    fontSizes: {
      titlePx: Math.round(48 * unit),
      primaryPx: mainFontPx,
      secondaryPx: Math.round(28 * unit),
      minPx: Math.round(24 * unit),
    },
  };
}

/**
 * 计算 `principle_formula_stage` 横竖屏下公式主体、引线注释卡与结论栏的包围盒。
 * 1080p 横屏下公式主体字号不小于 64px（超宽多项目自动折行，绝不压扁字号）。
 */
export function computeFormulaStageLayout(
  width: number,
  height: number,
  props: Pick<PrincipleFormulaStageProps, 'lhs' | 'terms' | 'result'>,
): FormulaStageLayout {
  const grid = computePrincipleLayout(width, height);
  return grid.portrait
    ? computePortraitFormulaStage(grid, props)
    : computeLandscapeFormulaStage(grid, props);
}
