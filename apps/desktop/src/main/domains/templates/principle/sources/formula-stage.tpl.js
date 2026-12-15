export function renderFrame(ctx) {
  const { ctx2d: g, width, height, theme, props } = ctx;
  const pal = __pDeriveTheme(theme);
  const layout = __pLayout(width, height);
  const u = layout.unit;
  const pen = __pCreatePen(g, pal, layout);
  const dur = __pClipDurationSec(ctx);
  const t = __pClipTimeSec(ctx);

  const title = String(props.title || '公式推演舞台');
  const lhs = typeof props.lhs === 'string' && props.lhs.trim() ? props.lhs.trim() : '';
  const rawTerms = Array.isArray(props.terms) && props.terms.length > 0 ? props.terms.slice(0, 8) : [];
  const terms = rawTerms.map((item) => ({
    text: String(item && item.text ? item.text : ''),
    note: item && typeof item.note === 'string' && item.note.trim() ? item.note.trim() : '',
    tone: String(item && item.tone ? item.tone : 'accent'),
  }));
  const resultText = typeof props.result === 'string' && props.result.trim() ? props.result.trim() : '';
  const beats = Array.isArray(props.beats) ? props.beats : undefined;

  const n = Math.max(1, terms.length);
  const lhsStepIdx = lhs ? 1 : -1;
  const firstTermStepIdx = lhs ? 2 : 1;
  const resultStepIdx = resultText ? firstTermStepIdx + n : -1;
  const totalSteps = 1 + (lhs ? 1 : 0) + n + (resultText ? 1 : 0);

  const titleP = __pBeatProgress(t, beats, 0, totalSteps, dur, 0.42);
  const lhsP = lhsStepIdx >= 0 ? __pBeatProgress(t, beats, lhsStepIdx, totalSteps, dur, 0.42) : 0;
  const termP = terms.map((_, i) => __pBeatProgress(t, beats, firstTermStepIdx + i, totalSteps, dur, 0.46));
  const resultP = resultStepIdx >= 0 ? __pBeatProgress(t, beats, resultStepIdx, totalSteps, dur, 0.48) : 0;

  const toneColors = (tone) => {
    if (tone === 'positive') return { fg: pal.positive, bg: pal.positiveSoft };
    if (tone === 'negative') return { fg: pal.negative, bg: pal.negativeSoft };
    if (tone === 'neutral') return { fg: pal.muted, bg: pal.panelAlt };
    return { fg: pal.accent, bg: pal.accentSoft };
  };

  ctx.clear(pal.bg);
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  pen.background();

  // 1. 标题按第 0 步节拍出现。
  if (titleP > 0) {
    g.save();
    g.globalAlpha = titleP;
    const activeCount = termP.reduce((s, p) => s + (p > 0.01 ? 1 : 0), 0);
    const badge = resultP > 0.2 ? '结论' : activeCount > 0 ? '拆解 ' + activeCount + '/' + n : '公式舞台';
    pen.head(title, badge);
    g.restore();
  }

  const main = layout.main;
  const portrait = layout.portrait;
  const hasNotes = terms.some((item) => Boolean(item.note));

  if (portrait) {
    // 竖屏 9:16：纵向铺满 main 区，每个公式项占一行并配引线注释卡，结论栏贴齐安全区底部。
    const gapY = Math.round(18 * u);
    const resultH = resultText ? Math.round(132 * u) : 0;
    const resultBox = resultText
      ? { x: main.x, y: main.y + main.height - resultH, width: main.width, height: resultH }
      : null;
    const lhsH = lhs ? Math.round(112 * u) : 0;
    const lhsBox = lhs ? { x: main.x, y: main.y, width: main.width, height: lhsH } : null;
    const listTop = lhsBox ? lhsBox.y + lhsBox.height + gapY : main.y;
    const listBottom = resultBox ? resultBox.y - gapY : main.y + main.height;
    const listH = Math.max(180 * u, listBottom - listTop);
    const stageBox = { x: main.x, y: listTop, width: main.width, height: listH };

    const stagePadX = Math.round(20 * u);
    const stagePadY = Math.round(18 * u);
    const innerX = stageBox.x + stagePadX;
    const innerW = stageBox.width - stagePadX * 2;
    const innerH = Math.max(120 * u, stageBox.height - stagePadY * 2);

    const rowGap = Math.round((n >= 6 ? 12 : 16) * u);
    const maxRowH = Math.round((n === 1 ? 480 : n === 2 ? 320 : 260) * u);
    const rowH = Math.min(maxRowH, Math.max(56 * u, (innerH - rowGap * (n - 1)) / n));
    const totalH = n * rowH + (n - 1) * rowGap;
    const startY = stageBox.y + stagePadY + Math.max(0, (innerH - totalH) / 2);
    const mainFontPx = Math.round(__pClamp(rowH * 0.44, 42 * u, 66 * u));
    const noteFontPx = Math.round((n <= 4 ? 34 : n <= 5 ? 30 : 28) * u);
    const noteMinFontPx = Math.round((n <= 5 ? 28 : 24) * u);

    // 竖屏公式拆解区底板（与横屏公式舞台视觉语言一致，保证主区视觉饱满）。
    pen.box(stageBox.x, stageBox.y, stageBox.width, stageBox.height, {
      fill: __pRgba(pal.panel, 0.42),
      stroke: __pRgba(pal.edge, 0.55),
      radius: 22 * u,
      lineWidth: 2 * u,
    });
    pen.box(stageBox.x + stageBox.width * 0.16, stageBox.y + 2 * u, stageBox.width * 0.68, 4 * u, {
      fill: pal.accent,
      radius: 2 * u,
    });

    if (lhsBox && lhsP > 0) {
      g.save();
      g.globalAlpha = lhsP;
      pen.box(lhsBox.x, lhsBox.y, lhsBox.width, lhsBox.height, {
        fill: pal.panel,
        stroke: pal.edge,
        radius: 18 * u,
        lineWidth: 2.2 * u,
      });
      __pDrawMath(
        g,
        lhs,
        lhsBox.x + lhsBox.width / 2,
        lhsBox.y + lhsBox.height / 2,
        Math.max(mainFontPx, Math.round(56 * u)),
        lhsBox.width - 44 * u,
        pal.ink,
        800,
        pal.fontFamily,
      );
      g.restore();
    }

    for (let i = 0; i < n; i++) {
      const p = termP[i];
      const item = terms[i];
      const tc = toneColors(item.tone);
      const y = startY + i * (rowH + rowGap);
      if (p <= 0) {
        pen.box(innerX, y, innerW, rowH, {
          fill: __pRgba(pal.panelAlt, 0.28),
          stroke: __pRgba(pal.edge, 0.28),
          radius: 16 * u,
          lineWidth: 1.6 * u,
        });
        continue;
      }
      const lift = (1 - __pEaseOutCubic(p)) * 14 * u;
      g.save();
      g.globalAlpha = p;
      if (item.note) {
        const termW = Math.round(innerW * 0.43);
        const gapX = Math.round(22 * u);
        const noteW = innerW - termW - gapX;
        const tBox = { x: innerX, y: y + lift, width: termW, height: rowH };
        const nBox = { x: innerX + termW + gapX, y: y + lift, width: noteW, height: rowH };
        pen.box(tBox.x, tBox.y, tBox.width, tBox.height, {
          fill: tc.bg,
          stroke: tc.fg,
          radius: 18 * u,
          lineWidth: 3 * u,
        });
        __pDrawMath(
          g,
          item.text,
          tBox.x + tBox.width / 2,
          tBox.y + tBox.height / 2,
          mainFontPx,
          tBox.width - 28 * u,
          item.tone === 'neutral' ? pal.ink : tc.fg,
          800,
          pal.fontFamily,
        );
        const ly = tBox.y + tBox.height / 2;
        pen.line(tBox.x + tBox.width, ly, nBox.x, ly, tc.fg, 3.2 * u);
        pen.dot(tBox.x + tBox.width, ly, 5.5 * u, tc.fg);
        pen.box(nBox.x, nBox.y, nBox.width, nBox.height, {
          fill: pal.panel,
          stroke: pal.edge,
          radius: 16 * u,
          lineWidth: 2 * u,
        });
        pen.box(nBox.x + 16 * u, nBox.y + 3 * u, nBox.width - 32 * u, 4 * u, {
          fill: tc.fg,
          radius: 2 * u,
        });
        pen.wrappedText(item.note, nBox.x + nBox.width / 2, nBox.y + nBox.height * 0.53, nBox.width - 28 * u, nBox.height - 20 * u, {
          size: noteFontPx,
          minSize: noteMinFontPx,
          color: pal.ink,
          weight: 600,
          maxLines: rowH >= 190 * u ? 4 : rowH >= 120 * u ? 3 : 2,
        });
      } else {
        pen.box(innerX, y + lift, innerW, rowH, {
          fill: tc.bg,
          stroke: tc.fg,
          radius: 18 * u,
          lineWidth: 3 * u,
        });
        __pDrawMath(
          g,
          item.text,
          innerX + innerW / 2,
          y + lift + rowH / 2,
          mainFontPx,
          innerW - 44 * u,
          item.tone === 'neutral' ? pal.ink : tc.fg,
          800,
          pal.fontFamily,
        );
      }
      g.restore();
    }

    if (resultBox && resultP > 0) {
      g.save();
      g.globalAlpha = resultP;
      const lift = (1 - __pEaseOutCubic(resultP)) * 18 * u;
      const ry = resultBox.y + lift;
      pen.highlightStroke(resultBox.x, ry, resultBox.width, resultBox.height, pal.accent, 18 * u, 3.2 * u);
      pen.box(resultBox.x, ry, resultBox.width, resultBox.height, {
        fill: pal.accentSoft,
        stroke: pal.accent,
        radius: 18 * u,
        lineWidth: 3 * u,
      });
      const tagW = 128 * u;
      const tagH = 38 * u;
      pen.chip('结论', resultBox.x + (resultBox.width - tagW) / 2, ry + 16 * u, tagW, tagH, {
        fill: pal.accent,
        stroke: pal.accent,
        color: pal.dark ? '#08111c' : '#ffffff',
        fontSize: 24 * u,
        minSize: 24 * u,
        radius: tagH / 2,
        weight: 800,
      });
      __pDrawMath(
        g,
        resultText,
        resultBox.x + resultBox.width / 2,
        ry + resultBox.height * 0.68,
        Math.round(44 * u),
        resultBox.width - 48 * u,
        pal.ink,
        800,
        pal.fontFamily,
      );
      g.restore();
    }
    g.restore();
    return;
  }

  // 横屏 16:9：公式大字号舞台（1080p >= 64px）+ 折线引线注释 + 结论高亮条。
  const resultH = resultText ? Math.round(104 * u) : 0;
  const resultGap = resultText ? Math.round(22 * u) : 0;
  const resultBox = resultText
    ? { x: main.x, y: main.y + main.height - resultH, width: main.width, height: resultH }
    : null;
  const availH = (resultBox ? resultBox.y - resultGap : main.y + main.height) - main.y;
  const noteH = hasNotes ? Math.round(146 * u) : 0;
  const leaderH = hasNotes ? Math.round(58 * u) : 0;
  const stageH = hasNotes ? Math.max(180 * u, availH - noteH - leaderH) : Math.max(240 * u, availH);
  const stageBox = { x: main.x, y: main.y, width: main.width, height: stageH };

  // 公式舞台底板。
  pen.box(stageBox.x, stageBox.y, stageBox.width, stageBox.height, {
    fill: pal.panel,
    stroke: pal.edge,
    radius: 22 * u,
    lineWidth: 2.2 * u,
  });
  pen.box(stageBox.x + stageBox.width * 0.15, stageBox.y + 2 * u, stageBox.width * 0.7, 4 * u, {
    fill: pal.accent,
    radius: 2 * u,
  });

  const minFont = Math.round(64 * u);
  let mainFontPx = Math.round((n <= 4 ? 74 : 68) * u);
  const padX = Math.round(32 * u);
  const innerW = stageBox.width - padX * 2;
  const chipPadX = Math.round(26 * u);
  const chipGap = Math.round(18 * u);
  const lhsEm = lhs ? __pEstimateMathEm(lhs) : 0;
  const termEms = terms.map((item) => __pEstimateMathEm(item.text));
  const computeWidths = (fs) => {
    const lW = lhs ? Math.max(fs * 1.4, lhsEm * fs + chipPadX * 0.8) : 0;
    const tWs = termEms.map((em) => Math.max(fs * 1.5, em * fs + chipPadX * 2));
    return { lW, tWs };
  };
  let sizes = computeWidths(mainFontPx);
  const totalSingleW =
    (sizes.lW > 0 ? sizes.lW + chipGap : 0) +
    sizes.tWs.reduce((sum, w) => sum + w, 0) +
    Math.max(0, n - 1) * chipGap;
  if (totalSingleW > innerW) {
    const scaled = Math.floor((mainFontPx * innerW) / totalSingleW);
    mainFontPx = scaled >= minFont ? scaled : minFont;
    sizes = computeWidths(mainFontPx);
  }

  const entries = [];
  if (lhs) entries.push({ isLhs: true, index: -1, width: Math.min(sizes.lW, innerW) });
  sizes.tWs.forEach((w, idx) => entries.push({ isLhs: false, index: idx, width: Math.min(w, innerW) }));

  const rows = [];
  let curRow = [];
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

  const chipH = Math.min(
    Math.round(mainFontPx * 1.62),
    Math.max(
      Math.round(mainFontPx * 1.25),
      Math.floor((stageBox.height - Math.round(28 * u) - (rows.length - 1) * Math.round(18 * u)) / rows.length),
    ),
  );
  const rowGapY = rows.length > 1 ? Math.round(18 * u) : 0;
  const totalRowsH = rows.length * chipH + (rows.length - 1) * rowGapY;
  const rowsTop = stageBox.y + Math.max(Math.round(12 * u), (stageBox.height - totalRowsH) / 2);

  let lhsBox = null;
  const termBoxes = new Array(n);
  rows.forEach((row, rIdx) => {
    const rawRowW = row.reduce((s, e) => s + e.width, 0) + Math.max(0, row.length - 1) * chipGap;
    const compress = rawRowW > innerW ? innerW / rawRowW : 1;
    const effGap = chipGap * compress;
    const effRowW = rawRowW * compress;
    let cursorX = stageBox.x + (stageBox.width - effRowW) / 2;
    const y = rowsTop + rIdx * (chipH + rowGapY);
    for (const entry of row) {
      const w = entry.width * compress;
      const rect = { x: cursorX, y, width: w, height: chipH };
      if (entry.isLhs) lhsBox = rect;
      else termBoxes[entry.index] = rect;
      cursorX += w + effGap;
    }
  });

  // 2. 绘制等式左边（按第 1 步节拍出现）。
  if (lhsBox && lhsP > 0) {
    g.save();
    g.globalAlpha = lhsP;
    __pDrawMath(
      g,
      lhs,
      lhsBox.x + lhsBox.width / 2,
      lhsBox.y + lhsBox.height / 2,
      mainFontPx,
      lhsBox.width - 12 * u,
      pal.ink,
      800,
      pal.fontFamily,
    );
    g.restore();
  }

  // 计算下方注释卡包围盒。
  const noteBoxes = new Array(n).fill(null);
  const notedIndices = [];
  terms.forEach((item, idx) => {
    if (item.note) notedIndices.push(idx);
  });
  if (notedIndices.length > 0) {
    const noteTop = stageBox.y + stageBox.height + leaderH;
    const noteGap = Math.round(20 * u);
    const maxNoteW = Math.round(420 * u);
    const colW = Math.min(maxNoteW, (main.width - noteGap * (notedIndices.length - 1)) / notedIndices.length);
    const totalNoteW = notedIndices.length * colW + (notedIndices.length - 1) * noteGap;
    const noteStartX = main.x + (main.width - totalNoteW) / 2;
    notedIndices.forEach((termIdx, posIdx) => {
      noteBoxes[termIdx] = {
        x: noteStartX + posIdx * (colW + noteGap),
        y: noteTop,
        width: colW,
        height: noteH,
      };
    });
  }

  // 3. 逐项点亮公式项并画出折线引线与注释卡。
  for (let i = 0; i < n; i++) {
    const p = termP[i];
    const item = terms[i];
    const tBox = termBoxes[i];
    if (!tBox) continue;
    const tc = toneColors(item.tone);
    const isLatest = p > 0 && (i === n - 1 ? resultP < 0.1 : termP[i + 1] < 0.1);

    if (p > 0) {
      g.save();
      g.globalAlpha = p;
      const lift = (1 - __pEaseOutCubic(p)) * 12 * u;
      const drawY = tBox.y + lift;
      if (isLatest) {
        pen.highlightStroke(tBox.x, drawY, tBox.width, tBox.height, tc.fg, 16 * u, 3 * u);
      }
      pen.box(tBox.x, drawY, tBox.width, tBox.height, {
        fill: tc.bg,
        stroke: tc.fg,
        radius: 16 * u,
        lineWidth: (isLatest ? 3.4 : 2.4) * u,
      });
      __pDrawMath(
        g,
        item.text,
        tBox.x + tBox.width / 2,
        drawY + tBox.height / 2,
        mainFontPx,
        tBox.width - 20 * u,
        item.tone === 'neutral' ? pal.ink : tc.fg,
        800,
        pal.fontFamily,
      );

      // 引线与下方注释卡。
      const nBox = noteBoxes[i];
      if (nBox && item.note) {
        const sx = tBox.x + tBox.width / 2;
        const sy = drawY + tBox.height;
        const ex = nBox.x + nBox.width / 2;
        const ey = nBox.y;
        const elbowY = stageBox.y + stageBox.height + leaderH * (0.36 + (i % 2) * 0.24);
        const seg1 = __pClamp(p * 2.2, 0, 1);
        const seg2 = __pClamp((p - 0.35) * 2.2, 0, 1);
        const seg3 = __pClamp((p - 0.58) * 2.4, 0, 1);
        pen.dot(sx, sy, 5.5 * u, tc.fg);
        pen.line(sx, sy, sx, __pMix(sy, elbowY, seg1), tc.fg, 3 * u);
        if (seg2 > 0) pen.line(sx, elbowY, __pMix(sx, ex, seg2), elbowY, tc.fg, 3 * u);
        if (seg3 > 0) {
          pen.line(ex, elbowY, ex, __pMix(elbowY, ey, seg3), tc.fg, 3 * u);
          if (seg3 > 0.85) pen.dot(ex, ey, 5 * u, tc.fg);
        }
        const cardP = __pClamp((p - 0.25) / 0.75, 0, 1);
        if (cardP > 0) {
          g.save();
          g.globalAlpha = cardP;
          pen.box(nBox.x, nBox.y, nBox.width, nBox.height, {
            fill: pal.panel,
            stroke: isLatest ? tc.fg : pal.edge,
            radius: 14 * u,
            lineWidth: (isLatest ? 2.8 : 2) * u,
          });
          pen.box(nBox.x + 16 * u, nBox.y + 3 * u, nBox.width - 32 * u, 4 * u, {
            fill: tc.fg,
            radius: 2 * u,
          });
          pen.wrappedText(item.note, nBox.x + nBox.width / 2, nBox.y + nBox.height * 0.54, nBox.width - 30 * u, nBox.height - 24 * u, {
            size: 28 * u,
            minSize: 24 * u,
            color: pal.ink,
            weight: 600,
            maxLines: 3,
          });
          g.restore();
        }
      }
      g.restore();
    } else {
      // 未揭示前显示极淡的占位槽，让观众预期公式结构。
      pen.box(tBox.x, tBox.y, tBox.width, tBox.height, {
        fill: __pRgba(pal.panelAlt, 0.32),
        stroke: __pRgba(pal.edge, 0.3),
        radius: 16 * u,
        lineWidth: 1.6 * u,
      });
    }
  }

  // 4. 最终结论高亮栏。
  if (resultBox && resultP > 0) {
    g.save();
    g.globalAlpha = resultP;
    const lift = (1 - __pEaseOutCubic(resultP)) * 18 * u;
    const ry = resultBox.y + lift;
    pen.highlightStroke(resultBox.x, ry, resultBox.width, resultBox.height, pal.accent, 18 * u, 3.2 * u);
    pen.box(resultBox.x, ry, resultBox.width, resultBox.height, {
      fill: pal.accentSoft,
      stroke: pal.accent,
      radius: 18 * u,
      lineWidth: 3 * u,
    });
    const tagW = 132 * u;
    pen.chip('结论', resultBox.x + 24 * u, ry + (resultBox.height - 48 * u) / 2, tagW, 48 * u, {
      fill: pal.accent,
      stroke: pal.accent,
      color: pal.dark ? '#08111c' : '#ffffff',
      fontSize: 24 * u,
      minSize: 24 * u,
      radius: 24 * u,
      weight: 800,
    });
    __pDrawMath(
      g,
      resultText,
      resultBox.x + tagW + 44 * u + (resultBox.width - tagW - 68 * u) / 2,
      ry + resultBox.height / 2,
      Math.round(46 * u),
      resultBox.width - tagW - 76 * u,
      pal.ink,
      800,
      pal.fontFamily,
    );
    g.restore();
  }

  g.restore();
}
