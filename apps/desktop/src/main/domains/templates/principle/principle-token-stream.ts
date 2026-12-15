/**
 * `principle_token_stream`（Token 序列流水线）模板的默认参数、纯布局计算与渲染正文导出。
 */

import type { PrincipleTokenStreamProps } from '@linetest/contracts';
import {
  computePrincipleLayout,
  type PrincipleFontSizes,
  type PrincipleLayoutGrid,
  type PrincipleRect,
} from './principle-template-base.js';
import tokenStreamSource from './sources/token-stream.tpl.js?raw';

/** `principle_token_stream` 模板布局计算结果（供渲染和单元测试共用）。 */
export interface TokenStreamLayout {
  readonly grid: PrincipleLayoutGrid;
  readonly header: PrincipleRect;
  readonly contextBox: PrincipleRect | null;
  readonly producerBox: PrincipleRect;
  readonly verifierBox: PrincipleRect | null;
  readonly streamBox: PrincipleRect;
  readonly tokenBoxes: readonly PrincipleRect[];
  readonly tokenRows: number;
  readonly tokenCols: number;
  readonly footerBox: PrincipleRect;
  readonly fontSizes: PrincipleFontSizes;
}

/** `principle_token_stream` 默认演示参数。 */
export const TOKEN_STREAM_DEFAULT_PROPS: PrincipleTokenStreamProps = {
  title: '投机解码：草稿生成与并行验收',
  context: '天气预报：今天多云，',
  producer: '草稿模型',
  verifier: '大模型',
  tokens: [
    { text: '明天', state: 'accepted', note: 'p ≥ q 直接通过' },
    { text: '转', state: 'accepted', note: 'p ≥ q 直接通过' },
    { text: '晴', state: 'rejected', note: '高估被拒' },
    { text: '。', state: 'draft', note: '后续作废' },
    { text: '阴', state: 'resampled', note: '正差额补采' },
  ],
};

/** `principle_token_stream` 的 Canvas 2D 纯帧渲染正文。 */
export const TOKEN_STREAM_TEMPLATE_BODY = tokenStreamSource;

/** 返回 `principle_token_stream` 的规范节拍步数：N 个 token +（若含 verifier）验收与汇总 2 步。 */
export function tokenStreamStepCount(
  props: Pick<PrincipleTokenStreamProps, 'tokens' | 'verifier'>,
): number {
  return props.tokens.length + (props.verifier ? 2 : 0);
}

function layoutPortraitTokenGrid(streamBox: PrincipleRect, n: number, unit: number) {
  const padX = Math.round(20 * unit);
  const padY = Math.round(16 * unit);
  const innerX = streamBox.x + padX;
  const innerW = streamBox.width - padX * 2;
  const innerH = Math.max(120 * unit, streamBox.height - padY * 2);

  const tokenCols = n <= 4 ? 1 : 2;
  const tokenRows = Math.ceil(n / tokenCols);
  const colGap = tokenCols === 2 ? Math.round(28 * unit) : 0;
  const rowGap = Math.round((tokenRows >= 5 ? 12 : 18) * unit);
  const labelHead = Math.round((tokenRows >= 5 ? 26 : 30) * unit);
  const cellW = (innerW - colGap * (tokenCols - 1)) / tokenCols;
  const maxCardH = Math.round((n === 1 ? 320 : tokenCols === 1 ? 240 : 210) * unit);
  const availPerRow = (innerH - rowGap * (tokenRows - 1)) / tokenRows;
  const cardH = Math.max(44 * unit, Math.min(maxCardH, availPerRow - labelHead));
  const totalUsedH = tokenRows * (cardH + labelHead) + (tokenRows - 1) * rowGap;
  const startY = streamBox.y + padY + Math.max(0, (innerH - totalUsedH) / 2) + labelHead;

  const tokenBoxes: PrincipleRect[] = [];
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / tokenCols);
    const col = i % tokenCols;
    const itemsInRow = row === tokenRows - 1 ? n - row * tokenCols : tokenCols;
    const rowW = itemsInRow * cellW + (itemsInRow - 1) * colGap;
    const rowStartX = innerX + (innerW - rowW) / 2;
    tokenBoxes.push({
      x: rowStartX + col * (cellW + colGap),
      y: startY + row * (cardH + labelHead + rowGap),
      width: cellW,
      height: cardH,
    });
  }
  return { tokenBoxes, tokenRows, tokenCols };
}

function computePortraitTokenStream(
  grid: PrincipleLayoutGrid,
  props: Pick<PrincipleTokenStreamProps, 'context' | 'tokens' | 'verifier'>,
): TokenStreamLayout {
  const { main, unit } = grid;
  const n = Math.max(1, props.tokens.length);
  const contextBox: PrincipleRect | null = props.context
    ? { x: main.x, y: main.y, width: main.width, height: Math.round(68 * unit) }
    : null;
  const actorY = contextBox ? contextBox.y + contextBox.height + Math.round(18 * unit) : main.y;
  const actorH = Math.round(128 * unit);
  const actorGap = Math.round(18 * unit);
  const producerBox: PrincipleRect = props.verifier
    ? { x: main.x, y: actorY, width: (main.width - actorGap) / 2, height: actorH }
    : { x: main.x, y: actorY, width: main.width, height: actorH };
  const verifierBox: PrincipleRect | null = props.verifier
    ? {
        x: main.x + producerBox.width + actorGap,
        y: actorY,
        width: (main.width - actorGap) / 2,
        height: actorH,
      }
    : null;

  const footerH = Math.round(124 * unit);
  const footerBox: PrincipleRect = {
    x: main.x,
    y: main.y + main.height - footerH,
    width: main.width,
    height: footerH,
  };
  const streamTop = actorY + actorH + Math.round(20 * unit);
  const streamBottom = footerBox.y - Math.round(20 * unit);
  const streamBox: PrincipleRect = {
    x: main.x,
    y: streamTop,
    width: main.width,
    height: Math.max(180 * unit, streamBottom - streamTop),
  };

  const { tokenBoxes, tokenRows, tokenCols } = layoutPortraitTokenGrid(streamBox, n, unit);
  const primaryBase = tokenCols === 1 ? 52 : tokenRows <= 4 ? 48 : 40;
  return {
    grid,
    header: grid.header,
    contextBox,
    producerBox,
    verifierBox,
    streamBox,
    tokenBoxes,
    tokenRows,
    tokenCols,
    footerBox,
    fontSizes: {
      titlePx: Math.round(46 * unit),
      primaryPx: Math.round(primaryBase * unit),
      secondaryPx: Math.round(28 * unit),
      minPx: Math.round(24 * unit),
    },
  };
}

function layoutLandscapeActors(
  main: PrincipleRect,
  bodyTop: number,
  bodyH: number,
  options: {
    readonly leftW: number;
    readonly unit: number;
    readonly hasContext: boolean;
    readonly hasVerifier: boolean;
  },
) {
  const { leftW, unit, hasContext, hasVerifier } = options;
  const contextBox: PrincipleRect | null = hasContext
    ? { x: main.x, y: bodyTop, width: leftW, height: Math.round(58 * unit) }
    : null;
  const actorZoneTop = contextBox
    ? contextBox.y + contextBox.height + Math.round(30 * unit)
    : bodyTop + Math.round(20 * unit);
  const actorZoneH = bodyTop + bodyH - actorZoneTop;
  if (hasVerifier) {
    const gapA = Math.round(22 * unit);
    const eachH = Math.min(Math.round(150 * unit), Math.max(100 * unit, (actorZoneH - gapA) / 2));
    const startA = actorZoneTop + Math.max(0, (actorZoneH - (eachH * 2 + gapA)) / 2);
    return {
      contextBox,
      producerBox: { x: main.x, y: startA, width: leftW, height: eachH },
      verifierBox: { x: main.x, y: startA + eachH + gapA, width: leftW, height: eachH },
    };
  }
  const pH = Math.min(Math.round(192 * unit), Math.max(124 * unit, actorZoneH * 0.64));
  return {
    contextBox,
    producerBox: {
      x: main.x,
      y: actorZoneTop + Math.max(0, (actorZoneH - pH) / 2),
      width: leftW,
      height: pH,
    },
    verifierBox: null,
  };
}

function layoutLandscapeTokenGrid(streamBox: PrincipleRect, n: number, unit: number) {
  const tokenRows = n <= 5 ? 1 : 2;
  const tokenCols = Math.ceil(n / tokenRows);
  const colGap = Math.round((tokenCols >= 5 ? 34 : 46) * unit);
  const labelHead = Math.round(36 * unit);
  const noteFoot = Math.round(40 * unit);
  const rowGap = tokenRows === 2 ? Math.round(24 * unit) : 0;

  const cardW = Math.min(
    Math.round(240 * unit),
    (streamBox.width - colGap * (tokenCols - 1)) / tokenCols,
  );
  const maxCardH = Math.round((tokenRows === 1 ? 160 : 122) * unit);
  const availPerRow = (streamBox.height - rowGap * (tokenRows - 1)) / tokenRows;
  const cardH = Math.max(78 * unit, Math.min(maxCardH, availPerRow - labelHead - noteFoot));
  const rowBlockH = labelHead + cardH + noteFoot;
  const totalBlockH = tokenRows * rowBlockH + (tokenRows - 1) * rowGap;
  const blockTop = streamBox.y + Math.max(0, (streamBox.height - totalBlockH) / 2);

  const tokenBoxes: PrincipleRect[] = [];
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / tokenCols);
    const col = i % tokenCols;
    const rowCount = row === tokenRows - 1 ? n - row * tokenCols : tokenCols;
    const actualRowW = rowCount * cardW + (rowCount - 1) * colGap;
    const startX = streamBox.x + Math.max(0, (streamBox.width - actualRowW) / 2);
    tokenBoxes.push({
      x: startX + col * (cardW + colGap),
      y: blockTop + row * (rowBlockH + rowGap) + labelHead,
      width: cardW,
      height: cardH,
    });
  }
  return { tokenBoxes, tokenRows, tokenCols };
}

function computeLandscapeTokenStream(
  grid: PrincipleLayoutGrid,
  props: Pick<PrincipleTokenStreamProps, 'context' | 'tokens' | 'verifier'>,
): TokenStreamLayout {
  const { main, unit } = grid;
  const n = Math.max(1, props.tokens.length);
  const footerH = Math.round(124 * unit);
  const footerGap = Math.round(24 * unit);
  const footerBox: PrincipleRect = {
    x: main.x,
    y: main.y + main.height - footerH,
    width: main.width,
    height: footerH,
  };
  const bodyTop = main.y;
  const bodyH = Math.max(200 * unit, footerBox.y - footerGap - bodyTop);
  const leftW = Math.round(main.width * 0.225);
  const streamX = main.x + leftW + Math.round(main.width * 0.045);
  const streamBox: PrincipleRect = {
    x: streamX,
    y: bodyTop,
    width: main.x + main.width - streamX,
    height: bodyH,
  };

  const { contextBox, producerBox, verifierBox } = layoutLandscapeActors(main, bodyTop, bodyH, {
    leftW,
    unit,
    hasContext: Boolean(props.context),
    hasVerifier: Boolean(props.verifier),
  });
  const { tokenBoxes, tokenRows, tokenCols } = layoutLandscapeTokenGrid(streamBox, n, unit);

  return {
    grid,
    header: grid.header,
    contextBox,
    producerBox,
    verifierBox,
    streamBox,
    tokenBoxes,
    tokenRows,
    tokenCols,
    footerBox,
    fontSizes: {
      titlePx: Math.round(48 * unit),
      primaryPx: Math.round((tokenRows === 1 ? 48 : 42) * unit),
      secondaryPx: Math.round(28 * unit),
      minPx: Math.round(24 * unit),
    },
  };
}

/** 计算 `principle_token_stream` 横竖屏下全部关键元素的包围盒（全部严格位于安全区内，竖屏纵向铺满主区）。 */
export function computeTokenStreamLayout(
  width: number,
  height: number,
  props: Pick<PrincipleTokenStreamProps, 'context' | 'tokens' | 'verifier'>,
): TokenStreamLayout {
  const grid = computePrincipleLayout(width, height);
  return grid.portrait
    ? computePortraitTokenStream(grid, props)
    : computeLandscapeTokenStream(grid, props);
}
