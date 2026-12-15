const __pMatrixCharMap = {
  '.': 'empty',
  _: 'empty',
  '0': 'empty',
  '1': 'active',
  a: 'active',
  A: 'active',
  '#': 'active',
  x: 'masked',
  X: 'masked',
  '/': 'masked',
  '-': 'masked',
  m: 'masked',
  M: 'masked',
  v: 'accepted',
  V: 'accepted',
  '+': 'accepted',
  '✓': 'accepted',
  r: 'rejected',
  R: 'rejected',
  '!': 'rejected',
  '✗': 'rejected',
  '*': 'highlight',
  h: 'highlight',
  H: 'highlight',
};
const __pMatrixDefaultLegend = {
  active: '激活可见',
  masked: '掩码遮挡',
  accepted: '已通过',
  rejected: '被拒绝',
  highlight: '重点聚焦',
  empty: '空槽',
};
function __pMatrixStateStyle(state, pal, focused) {
  if (state === 'active') {
    return {
      fill: focused ? __pRgba(pal.accent, pal.dark ? 0.42 : 0.3) : pal.accentSoft,
      stroke: focused ? pal.accent : __pRgba(pal.accent, pal.dark ? 0.72 : 0.62),
      ink: focused ? pal.ink : pal.accent,
      dot: pal.accent,
    };
  }
  if (state === 'masked') {
    return {
      fill: pal.panelAlt,
      stroke: __pRgba(pal.edge, 0.8),
      ink: pal.subtle,
      dot: pal.subtle,
    };
  }
  if (state === 'accepted') {
    return {
      fill: focused ? __pRgba(pal.positive, pal.dark ? 0.36 : 0.25) : pal.positiveSoft,
      stroke: pal.positive,
      ink: pal.positive,
      dot: pal.positive,
    };
  }
  if (state === 'rejected') {
    return {
      fill: focused ? __pRgba(pal.negative, pal.dark ? 0.36 : 0.25) : pal.negativeSoft,
      stroke: pal.negative,
      ink: pal.negative,
      dot: pal.negative,
    };
  }
  if (state === 'highlight') {
    return {
      fill: focused ? __pRgba(pal.warning, pal.dark ? 0.38 : 0.26) : pal.warningSoft,
      stroke: pal.warning,
      ink: pal.warning,
      dot: pal.warning,
    };
  }
  return {
    fill: __pRgba(pal.panel, 0.55),
    stroke: __pRgba(pal.edge, 0.52),
    ink: pal.subtle,
    dot: pal.edge,
  };
}
function __pMatrixToneColor(tone, pal) {
  if (tone === 'positive') return { fg: pal.positive, bg: pal.positiveSoft };
  if (tone === 'negative') return { fg: pal.negative, bg: pal.negativeSoft };
  if (tone === 'warning') return { fg: pal.warning, bg: pal.warningSoft };
  if (tone === 'info') return { fg: pal.info, bg: pal.infoSoft };
  return { fg: pal.accent, bg: pal.accentSoft };
}
function __pDrawMatrixGlyph(g, pen, state, cx, cy, sz, style, u) {
  if (state === 'active') {
    pen.dot(cx, cy, Math.max(4 * u, sz * 0.14), style.dot);
  } else if (state === 'masked') {
    const d = sz * 0.22;
    pen.line(cx - d, cy + d, cx + d, cy - d, style.ink, Math.max(2 * u, sz * 0.055));
  } else if (state === 'accepted') {
    const r = sz * 0.22;
    const lw = Math.max(2.6 * u, sz * 0.075);
    pen.line(cx - r, cy + r * 0.05, cx - r * 0.2, cy + r * 0.85, style.ink, lw);
    pen.line(cx - r * 0.2, cy + r * 0.85, cx + r, cy - r * 0.75, style.ink, lw);
  } else if (state === 'rejected') {
    const d = sz * 0.2;
    const lw = Math.max(2.6 * u, sz * 0.075);
    pen.line(cx - d, cy - d, cx + d, cy + d, style.ink, lw);
    pen.line(cx + d, cy - d, cx - d, cy + d, style.ink, lw);
  } else if (state === 'highlight') {
    const r = sz * 0.2;
    g.beginPath();
    g.moveTo(cx, cy - r);
    g.lineTo(cx + r, cy);
    g.lineTo(cx, cy + r);
    g.lineTo(cx - r, cy);
    g.closePath ? g.closePath() : g.lineTo(cx, cy - r);
    g.fillStyle = style.ink;
    g.fill();
  }
}
export function renderFrame(ctx) {
  const { ctx2d: g, width, height, theme, props } = ctx;
  const pal = __pDeriveTheme(theme);
  const layout = __pLayout(width, height);
  const u = layout.unit;
  const pen = __pCreatePen(g, pal, layout);
  const dur = __pClipDurationSec(ctx);
  const t = __pClipTimeSec(ctx);

  const title = String(props.title || '矩阵与掩码网格');
  const rowLabel = typeof props.rowLabel === 'string' && props.rowLabel.trim() ? props.rowLabel.trim() : '';
  const colLabel = typeof props.colLabel === 'string' && props.colLabel.trim() ? props.colLabel.trim() : '';
  const rows = Array.isArray(props.rows) && props.rows.length > 0 ? props.rows.slice(0, 12).map((s) => String(s)) : ['R1'];
  const cols = Array.isArray(props.cols) && props.cols.length > 0 ? props.cols.slice(0, 12).map((s) => String(s)) : ['C1'];
  const rowCount = rows.length;
  const colCount = cols.length;

  const rawCells = Array.isArray(props.cells) ? props.cells : [];
  const cells = [];
  for (let r = 0; r < rowCount; r++) {
    const rawRow = rawCells[r];
    const rowArr = [];
    if (typeof rawRow === 'string') {
      const chars = Array.from(rawRow.replace(/\s+/g, ''));
      for (let c = 0; c < colCount; c++) {
        const ch = chars[c] || '.';
        rowArr.push({ state: __pMatrixCharMap[ch] || 'empty', text: '' });
      }
    } else if (Array.isArray(rawRow)) {
      for (let c = 0; c < colCount; c++) {
        const entry = rawRow[c];
        if (typeof entry === 'string') {
          rowArr.push({ state: entry, text: '' });
        } else if (entry && typeof entry === 'object') {
          rowArr.push({
            state: String(entry.state || 'empty'),
            text: typeof entry.text === 'string' ? entry.text.trim() : '',
          });
        } else {
          rowArr.push({ state: 'empty', text: '' });
        }
      }
    } else {
      for (let c = 0; c < colCount; c++) rowArr.push({ state: 'empty', text: '' });
    }
    cells.push(rowArr);
  }

  const regions = Array.isArray(props.regions)
    ? props.regions.slice(0, 8).map((reg) => ({
        rowStart: Math.max(0, Math.min(rowCount - 1, Number(reg.rowStart) || 0)),
        rowEnd: Math.max(0, Math.min(rowCount - 1, Number(reg.rowEnd) || 0)),
        colStart: Math.max(0, Math.min(colCount - 1, Number(reg.colStart) || 0)),
        colEnd: Math.max(0, Math.min(colCount - 1, Number(reg.colEnd) || 0)),
        label: String(reg.label || ''),
        note: typeof reg.note === 'string' ? reg.note.trim() : '',
        tone: String(reg.tone || 'accent'),
      }))
    : [];

  const stepMode =
    typeof props.steps === 'string' && props.steps
      ? props.steps
      : regions.length > 0
        ? 'region'
        : 'row';
  const totalSteps =
    stepMode === 'col'
      ? colCount
      : stepMode === 'diagonal'
        ? rowCount + colCount - 1
        : stepMode === 'region'
          ? Math.max(1, regions.length)
          : rowCount;
  const beats = Array.isArray(props.beats) ? props.beats : undefined;
  const stepProgress = [];
  for (let i = 0; i < totalSteps; i++) {
    stepProgress.push(__pBeatProgress(t, beats, i, totalSteps, dur, 0.42));
  }
  let currentStep = -1;
  for (let i = 0; i < totalSteps; i++) {
    if (stepProgress[i] > 0) currentStep = i;
  }

  // 构建图例条目：优先使用传入 legend，否则按矩阵中实际出现的状态自动生成。
  const legendEntries = [];
  const stateOrder = ['active', 'accepted', 'highlight', 'rejected', 'masked', 'empty'];
  if (props.legend && typeof props.legend === 'object') {
    for (const st of stateOrder) {
      const label = props.legend[st];
      if (typeof label === 'string' && label.trim()) {
        legendEntries.push({ state: st, label: label.trim() });
      }
    }
  }
  if (legendEntries.length === 0) {
    const present = {};
    for (let r = 0; r < rowCount; r++) {
      for (let c = 0; c < colCount; c++) {
        present[cells[r][c].state] = true;
      }
    }
    for (const st of stateOrder) {
      if (st === 'empty' && legendEntries.length > 0) continue;
      if (present[st]) legendEntries.push({ state: st, label: __pMatrixDefaultLegend[st] });
    }
  }

  // 与 computeMatrixGridLayout 严格一致的横竖屏几何计算。
  const main = layout.main;
  const portrait = layout.portrait;
  const maxDim = Math.max(rowCount, colCount);
  const primaryFontPx = Math.round(Math.max(40 * u, (portrait ? 44 : 46) * u));
  const secondaryFontPx = Math.round(Math.max(28 * u, (portrait ? 29 : 30) * u));

  const cellGap = Math.max(2, Math.round((maxDim >= 9 ? 5 : maxDim >= 6 ? 8 : 11) * u));
  const colLabelH = colLabel ? Math.round(44 * u) : 0;
  const colHeaderStaggered = portrait ? colCount >= 6 : colCount >= 7;
  const colTickRowH = Math.round(30 * u);
  const colTickRowGap = Math.round(4 * u);
  const colTicksH = colHeaderStaggered ? colTickRowH * 2 + colTickRowGap : Math.round(40 * u);
  const colHeaderGap = Math.round(12 * u);
  const topHeaderTotal = colLabelH + colTicksH + colHeaderGap;
  const rowHeaderGap = Math.round(14 * u);

  let gridPane;
  let infoPanelBox;
  let legendBox;
  let rowHeaderW;
  let cellSize;

  if (portrait) {
    rowHeaderW = Math.round(
      Math.min(main.width * 0.2, Math.max(104 * u, (colCount >= 9 ? 116 : 138) * u)),
    );
    const panelGap = Math.round(18 * u);
    const minLegendH = Math.round((maxDim >= 8 ? 112 : 96) * u);
    const minInfoH = Math.round(212 * u);
    const maxGridPaneH = Math.max(240 * u, main.height - minLegendH - minInfoH - panelGap * 2);
    const availCellsW = Math.max(60 * u, main.width - rowHeaderW - rowHeaderGap - 4 * u);
    const availCellsH = Math.max(60 * u, maxGridPaneH - topHeaderTotal);
    const rawCellW = (availCellsW - (colCount - 1) * cellGap) / colCount;
    const rawCellH = (availCellsH - (rowCount - 1) * cellGap) / rowCount;
    cellSize = Math.max(16, Math.floor(Math.min(rawCellW, rawCellH, Math.round(176 * u))));
    const matrixH = rowCount * cellSize + (rowCount - 1) * cellGap;
    const gridPaneH = Math.min(maxGridPaneH, topHeaderTotal + matrixH + Math.round(12 * u));
    gridPane = { x: main.x, y: main.y, width: main.width, height: gridPaneH };
    const remainY = gridPane.y + gridPane.height + panelGap;
    const remainH = Math.max(minLegendH + minInfoH + panelGap, main.y + main.height - remainY);
    const legendH = Math.min(Math.round(140 * u), Math.max(minLegendH, Math.round(remainH * 0.28)));
    const infoH = Math.max(120 * u, main.y + main.height - (remainY + legendH + panelGap));
    legendBox = { x: main.x, y: remainY, width: main.width, height: legendH };
    infoPanelBox = { x: main.x, y: legendBox.y + legendBox.height + panelGap, width: main.width, height: infoH };
  } else {
    const sideRatio = colCount >= 9 ? 0.3 : 0.34;
    const sideW = Math.round(main.width * sideRatio);
    const paneGap = Math.round(32 * u);
    const leftW = main.width - sideW - paneGap;
    const sideX = main.x + leftW + paneGap;
    const legendH = Math.round(Math.min(main.height * 0.36, 238 * u));
    const sideGap = Math.round(22 * u);
    const infoH = Math.max(180 * u, main.height - legendH - sideGap);
    gridPane = { x: main.x, y: main.y, width: leftW, height: main.height };
    infoPanelBox = { x: sideX, y: main.y, width: sideW, height: infoH };
    legendBox = { x: sideX, y: main.y + infoH + sideGap, width: sideW, height: legendH };
    rowHeaderW = Math.round(
      Math.min(leftW * 0.22, Math.max(118 * u, (colCount >= 9 ? 156 : 182) * u)),
    );
    const availCellsW = Math.max(60 * u, leftW - rowHeaderW - rowHeaderGap - 12 * u);
    const availCellsH = Math.max(60 * u, main.height - topHeaderTotal - 8 * u);
    const rawCellW = (availCellsW - (colCount - 1) * cellGap) / colCount;
    const rawCellH = (availCellsH - (rowCount - 1) * cellGap) / rowCount;
    cellSize = Math.max(16, Math.floor(Math.min(rawCellW, rawCellH, Math.round(164 * u))));
  }

  const pitch = cellSize + cellGap;
  const matrixW = colCount * cellSize + (colCount - 1) * cellGap;
  const matrixH = rowCount * cellSize + (rowCount - 1) * cellGap;
  const blockW = rowHeaderW + rowHeaderGap + matrixW;
  const blockLeft = gridPane.x + Math.max(0, (gridPane.width - blockW) / 2);
  const blockTop = gridPane.y + Math.max(0, (gridPane.height - (topHeaderTotal + matrixH)) / 2);
  const cellsOriginX = blockLeft + rowHeaderW + rowHeaderGap;
  const colTicksTop = blockTop + colLabelH;
  const cellsOriginY = colTicksTop + colTicksH + colHeaderGap;
  const axisFontPx = Math.round(Math.max(24 * u, Math.min(30 * u, cellSize * 0.44)));
  const cellFontPx = Math.round(Math.max(24 * u, Math.min(42 * u, cellSize * 0.46)));

  const statusTag =
    currentStep < 0
      ? '矩阵结构'
      : stepMode === 'region' && regions[currentStep]
        ? '分区 ' + (currentStep + 1) + '/' + totalSteps
        : '步骤 ' + (currentStep + 1) + '/' + totalSteps;

  ctx.clear(pal.bg);
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  pen.background();
  pen.head(title, statusTag);

  // 横屏视觉分割线。
  if (!portrait) {
    const divX = infoPanelBox.x - 16 * u;
    pen.line(divX, main.y + 8 * u, divX, main.y + main.height - 8 * u, __pRgba(pal.edge, 0.7), 2 * u);
  }

  // 1. 轴名与行列标签。
  if (colLabel) {
    pen.text(colLabel, cellsOriginX + matrixW / 2, blockTop + colLabelH * 0.36, {
      size: secondaryFontPx,
      minSize: 24 * u,
      color: pal.muted,
      align: 'center',
      weight: 700,
      maxWidth: matrixW,
    });
  }
  if (rowLabel) {
    const rlH = Math.min(colTicksH, Math.round(34 * u));
    pen.text(rowLabel, blockLeft + rowHeaderW - 4 * u, cellsOriginY - colHeaderGap - rlH / 2, {
      size: secondaryFontPx,
      minSize: 24 * u,
      color: pal.muted,
      align: 'right',
      weight: 700,
      maxWidth: rowHeaderW,
    });
  }

  const activeRegion = stepMode === 'region' && currentStep >= 0 ? regions[currentStep] : null;
  for (let c = 0; c < colCount; c++) {
    const centerX = cellsOriginX + c * pitch + cellSize / 2;
    let tickX;
    let tickY;
    let tickW;
    let tickH;
    if (colHeaderStaggered) {
      const staggerRow = c % 2;
      const maxHalf = Math.min(pitch - 3 * u, centerX - cellsOriginX, cellsOriginX + matrixW - centerX);
      const halfW = Math.max(cellSize / 2, maxHalf);
      tickW = Math.min(matrixW, halfW * 2);
      tickX = Math.max(cellsOriginX, Math.min(cellsOriginX + matrixW - tickW, centerX - tickW / 2));
      tickY = colTicksTop + staggerRow * (colTickRowH + colTickRowGap);
      tickH = colTickRowH;
      // 交错上行加细短引线指向对应列顶。
      if (staggerRow === 0) {
        pen.line(centerX, tickY + tickH, centerX, cellsOriginY - 4 * u, __pRgba(pal.edge, 0.45), 1.6 * u);
      }
    } else {
      tickX = cellsOriginX + c * pitch;
      tickY = colTicksTop;
      tickW = cellSize;
      tickH = colTicksH;
    }
    const colFocused =
      (stepMode === 'col' && currentStep === c) ||
      (activeRegion && c >= activeRegion.colStart && c <= activeRegion.colEnd);
    pen.text(cols[c], tickX + tickW / 2, tickY + tickH / 2, {
      size: axisFontPx,
      minSize: 24 * u,
      color: colFocused ? pal.warning : pal.ink,
      align: 'center',
      weight: colFocused ? 800 : 600,
      maxWidth: tickW - 2 * u,
    });
  }

  for (let r = 0; r < rowCount; r++) {
    const rowFocused =
      (stepMode === 'row' && currentStep === r) ||
      (activeRegion && r >= activeRegion.rowStart && r <= activeRegion.rowEnd);
    pen.text(rows[r], blockLeft + rowHeaderW - 4 * u, cellsOriginY + r * pitch + cellSize / 2, {
      size: axisFontPx,
      minSize: 24 * u,
      color: rowFocused ? pal.warning : pal.ink,
      align: 'right',
      weight: rowFocused ? 800 : 600,
      maxWidth: rowHeaderW - 6 * u,
    });
  }

  // 2. 绘制每个正方格：严格遵守节拍揭示，未到节拍只显示空白占位槽，杜绝剧透。
  const cellRadius = Math.max(4 * u, Math.min(12 * u, cellSize * 0.16));
  const regionBaseReveal = stepMode === 'region' ? stepProgress[0] || 0 : 0;

  for (let r = 0; r < rowCount; r++) {
    for (let c = 0; c < colCount; c++) {
      const cx = cellsOriginX + c * pitch;
      const cy = cellsOriginY + r * pitch;
      const cell = cells[r][c];

      let reveal = 0;
      let focused = false;
      if (stepMode === 'row') {
        reveal = stepProgress[r] || 0;
        focused = currentStep === r && reveal > 0;
      } else if (stepMode === 'col') {
        reveal = stepProgress[c] || 0;
        focused = currentStep === c && reveal > 0;
      } else if (stepMode === 'diagonal') {
        const diagIdx = r + c;
        reveal = stepProgress[diagIdx] || 0;
        focused = currentStep === diagIdx && reveal > 0;
      } else {
        reveal = regionBaseReveal;
        focused = Boolean(
          activeRegion &&
            r >= activeRegion.rowStart &&
            r <= activeRegion.rowEnd &&
            c >= activeRegion.colStart &&
            c <= activeRegion.colEnd,
        );
      }

      // 占位底框（始终可见以展示矩阵尺寸）。
      pen.box(cx, cy, cellSize, cellSize, {
        fill: __pRgba(pal.panel, 0.42),
        stroke: __pRgba(pal.edge, 0.48),
        radius: cellRadius,
        lineWidth: 1.6 * u,
      });

      if (reveal > 0) {
        const style = __pMatrixStateStyle(cell.state, pal, focused);
        const dimOutsideRegion =
          stepMode === 'region' && activeRegion && !focused ? 0.56 : 1;
        g.save();
        g.globalAlpha = reveal * dimOutsideRegion;
        pen.box(cx, cy, cellSize, cellSize, {
          fill: style.fill,
          stroke: style.stroke,
          radius: cellRadius,
          lineWidth: (focused ? 3.2 : 1.8) * u,
        });
        if (cell.text) {
          pen.text(cell.text, cx + cellSize / 2, cy + cellSize / 2, {
            size: cellFontPx,
            minSize: 20 * u,
            color: cell.state === 'masked' ? pal.muted : pal.ink,
            align: 'center',
            weight: 800,
            maxWidth: cellSize - 8 * u,
          });
        } else {
          __pDrawMatrixGlyph(g, pen, cell.state, cx + cellSize / 2, cy + cellSize / 2, cellSize, style, u);
        }
        g.restore();
      }
    }
  }

  // 3. 分区矩形高亮框（严格按对应节拍出现，非 region 模式下需分区覆盖格子全部揭示后出现）。
  const revealedRegions = [];
  for (let i = 0; i < regions.length; i++) {
    const reg = regions[i];
    let rp = 0;
    if (stepMode === 'region') {
      rp = stepProgress[i] || 0;
    } else if (stepMode === 'row') {
      rp = stepProgress[reg.rowEnd] || 0;
    } else if (stepMode === 'col') {
      rp = stepProgress[reg.colEnd] || 0;
    } else {
      rp = stepProgress[reg.rowEnd + reg.colEnd] || 0;
    }
    if (rp <= 0) continue;
    revealedRegions.push({ index: i, reg, progress: rp });
    const rx = cellsOriginX + reg.colStart * pitch;
    const ry = cellsOriginY + reg.rowStart * pitch;
    const rw = (reg.colEnd - reg.colStart + 1) * cellSize + (reg.colEnd - reg.colStart) * cellGap;
    const rh = (reg.rowEnd - reg.rowStart + 1) * cellSize + (reg.rowEnd - reg.rowStart) * cellGap;
    const tc = __pMatrixToneColor(reg.tone, pal);
    const isCurrent = stepMode === 'region' ? i === currentStep : i === revealedRegions[revealedRegions.length - 1].index;
    g.save();
    g.globalAlpha = isCurrent ? rp : rp * 0.45;
    if (isCurrent) {
      pen.highlightStroke(rx - 3 * u, ry - 3 * u, rw + 6 * u, rh + 6 * u, tc.fg, cellRadius + 3 * u, 3.4 * u);
    } else {
      pen.box(rx - 2 * u, ry - 2 * u, rw + 4 * u, rh + 4 * u, {
        stroke: tc.fg,
        radius: cellRadius + 2 * u,
        lineWidth: 2.2 * u,
      });
    }
    g.restore();
  }

  // 4. 聚焦信息说明卡（展示当前激活分区或当前步骤的实时统计，不剧透后续步骤）。
  const latestRevealedRegion =
    activeRegion || (revealedRegions.length > 0 ? revealedRegions[revealedRegions.length - 1].reg : null);
  const infoTone = latestRevealedRegion
    ? __pMatrixToneColor(latestRevealedRegion.tone, pal)
    : { fg: pal.accent, bg: pal.accentSoft };
  pen.box(infoPanelBox.x, infoPanelBox.y, infoPanelBox.width, infoPanelBox.height, {
    fill: pal.panel,
    stroke: currentStep >= 0 ? infoTone.fg : pal.edge,
    radius: 18 * u,
    lineWidth: (currentStep >= 0 ? 2.8 : 2) * u,
  });
  pen.box(infoPanelBox.x + 22 * u, infoPanelBox.y + 3 * u, infoPanelBox.width - 44 * u, 5 * u, {
    fill: currentStep >= 0 ? infoTone.fg : pal.edge,
    radius: 2.5 * u,
  });

  const infoPadX = 26 * u;
  const infoInnerW = infoPanelBox.width - infoPadX * 2;
  const infoCenterX = infoPanelBox.x + infoPanelBox.width / 2;

  if (currentStep < 0) {
    pen.text(rowCount + ' × ' + colCount + ' 矩阵', infoCenterX, infoPanelBox.y + infoPanelBox.height * 0.4, {
      size: primaryFontPx,
      minSize: 36 * u,
      color: pal.ink,
      align: 'center',
      weight: 800,
      maxWidth: infoInnerW,
    });
    pen.wrappedText(
      '等待按节拍依次点亮各格状态',
      infoCenterX,
      infoPanelBox.y + infoPanelBox.height * 0.72,
      infoInnerW,
      infoPanelBox.height * 0.34,
      { size: secondaryFontPx, minSize: 24 * u, color: pal.muted, weight: 600, maxLines: 2 },
    );
  } else if (latestRevealedRegion) {
    // 顶部状态胶囊已展示「分区 x/y」，信息卡不再重复绘制分区序号胶囊，直接呈现高亮分区标题与说明。
    const showHighlightChip = stepMode !== 'region';
    if (showHighlightChip) {
      const chipW = Math.min(infoInnerW, 180 * u);
      const chipH = 38 * u;
      pen.chip('高亮分区', infoPanelBox.x + infoPadX, infoPanelBox.y + 22 * u, chipW, chipH, {
        fill: infoTone.bg,
        stroke: infoTone.fg,
        color: infoTone.fg,
        fontSize: 24 * u,
        minSize: 20 * u,
        radius: chipH / 2,
        weight: 700,
      });
    }
    const titleRatioY = showHighlightChip ? (portrait ? 0.45 : 0.36) : portrait ? 0.3 : 0.28;
    const noteRatioY = showHighlightChip ? (portrait ? 0.76 : 0.67) : portrait ? 0.68 : 0.6;
    pen.text(
      latestRevealedRegion.label,
      infoPanelBox.x + infoPadX,
      infoPanelBox.y + infoPanelBox.height * titleRatioY,
      {
        size: primaryFontPx,
        minSize: 36 * u,
        color: pal.ink,
        align: 'left',
        weight: 800,
        maxWidth: infoInnerW,
      },
    );
    const noteText =
      latestRevealedRegion.note ||
      '范围：行 ' +
        (latestRevealedRegion.rowStart + 1) +
        '–' +
        (latestRevealedRegion.rowEnd + 1) +
        ' · 列 ' +
        (latestRevealedRegion.colStart + 1) +
        '–' +
        (latestRevealedRegion.colEnd + 1);
    pen.wrappedText(
      noteText,
      infoPanelBox.x + infoPadX,
      infoPanelBox.y + infoPanelBox.height * noteRatioY,
      infoInnerW,
      infoPanelBox.height * (showHighlightChip ? 0.38 : 0.48),
      {
        size: secondaryFontPx,
        minSize: 24 * u,
        color: pal.muted,
        align: 'left',
        weight: 600,
        maxLines: portrait ? 3 : 4,
      },
    );
  } else {
    // 无分区模式：汇总当前步聚焦的行 / 列 / 对角线信息。
    let stepTitle = '';
    let stepDetail = '';
    if (stepMode === 'row') {
      const r = currentStep;
      let activeCnt = 0;
      let maskedCnt = 0;
      for (let c = 0; c < colCount; c++) {
        const st = cells[r][c].state;
        if (st === 'masked' || st === 'rejected') maskedCnt++;
        else if (st !== 'empty') activeCnt++;
      }
      stepTitle = '第 ' + (r + 1) + ' 行 · ' + rows[r];
      stepDetail = '有效 ' + activeCnt + ' 格 · 遮挡/拒绝 ' + maskedCnt + ' 格';
    } else if (stepMode === 'col') {
      const c = currentStep;
      let activeCnt = 0;
      for (let r = 0; r < rowCount; r++) {
        const st = cells[r][c].state;
        if (st !== 'empty' && st !== 'masked' && st !== 'rejected') activeCnt++;
      }
      stepTitle = '第 ' + (c + 1) + ' 列 · ' + cols[c];
      stepDetail = '本列点亮 ' + activeCnt + ' / ' + rowCount + ' 格';
    } else {
      stepTitle = '对角波前 #' + (currentStep + 1);
      stepDetail = '已推进 ' + (currentStep + 1) + ' / ' + totalSteps + ' 条对角线';
    }
    pen.text(stepTitle, infoPanelBox.x + infoPadX, infoPanelBox.y + infoPanelBox.height * 0.36, {
      size: primaryFontPx,
      minSize: 36 * u,
      color: pal.ink,
      align: 'left',
      weight: 800,
      maxWidth: infoInnerW,
    });
    pen.wrappedText(
      stepDetail,
      infoPanelBox.x + infoPadX,
      infoPanelBox.y + infoPanelBox.height * 0.7,
      infoInnerW,
      infoPanelBox.height * 0.36,
      {
        size: secondaryFontPx,
        minSize: 24 * u,
        color: pal.muted,
        align: 'left',
        weight: 600,
        maxLines: 2,
      },
    );
  }

  // 5. 图例面板（位于安全区内，竖屏在网格正下方，横屏在右下侧）。
  pen.box(legendBox.x, legendBox.y, legendBox.width, legendBox.height, {
    fill: pal.panel,
    stroke: pal.edge,
    radius: 16 * u,
    lineWidth: 2 * u,
  });
  const legCount = Math.max(1, legendEntries.length);
  const legCols = portrait ? Math.min(legCount, 3) : legCount <= 3 ? 1 : 2;
  const legRows = Math.ceil(legCount / legCols);
  const legPadX = 22 * u;
  const legPadY = 14 * u;
  const legCellW = (legendBox.width - legPadX * 2) / legCols;
  const legCellH = (legendBox.height - legPadY * 2) / legRows;
  const swatchSize = Math.min(30 * u, legCellH * 0.56);

  for (let i = 0; i < legendEntries.length; i++) {
    const entry = legendEntries[i];
    const lr = Math.floor(i / legCols);
    const lc = i % legCols;
    const sx = legendBox.x + legPadX + lc * legCellW;
    const cy = legendBox.y + legPadY + lr * legCellH + legCellH / 2;
    const style = __pMatrixStateStyle(entry.state, pal, true);
    pen.box(sx, cy - swatchSize / 2, swatchSize, swatchSize, {
      fill: style.fill,
      stroke: style.stroke,
      radius: 6 * u,
      lineWidth: 2 * u,
    });
    __pDrawMatrixGlyph(g, pen, entry.state, sx + swatchSize / 2, cy, swatchSize, style, u);
    pen.text(entry.label, sx + swatchSize + 12 * u, cy, {
      size: secondaryFontPx,
      minSize: 24 * u,
      color: pal.ink,
      align: 'left',
      weight: 600,
      maxWidth: legCellW - swatchSize - 22 * u,
    });
  }

  g.restore();
}
