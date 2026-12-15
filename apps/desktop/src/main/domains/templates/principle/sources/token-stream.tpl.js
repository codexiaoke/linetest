export function renderFrame(ctx) {
  const { ctx2d: g, width, height, theme, props } = ctx;
  const pal = __pDeriveTheme(theme);
  const layout = __pLayout(width, height);
  const u = layout.unit;
  const pen = __pCreatePen(g, pal, layout);
  const dur = __pClipDurationSec(ctx);
  const t = __pClipTimeSec(ctx);

  const title = String(props.title || 'Token 序列流水线');
  const contextText = typeof props.context === 'string' && props.context.trim() ? props.context.trim() : '';
  const producer = String(props.producer || '草稿模型');
  const verifier = typeof props.verifier === 'string' && props.verifier.trim() ? props.verifier.trim() : '';
  const rawTokens = Array.isArray(props.tokens) && props.tokens.length > 0 ? props.tokens.slice(0, 12) : [];
  const tokens = rawTokens.map((item) => ({
    text: String(item && item.text ? item.text : ''),
    state: String(item && item.state ? item.state : 'draft'),
    note: item && typeof item.note === 'string' && item.note.trim() ? item.note.trim() : '',
  }));
  const n = Math.max(1, tokens.length);
  const beats = Array.isArray(props.beats) ? props.beats : undefined;
  const totalSteps = n + (verifier ? 2 : 0);
  const resolved = __pResolveBeats(beats, totalSteps, dur);

  // 第 0..n-1 步为逐个 token 吐出；若有 verifier，第 n 步为验收扫描，第 n+1 步为汇总结论。
  const firstBeat = resolved[0] !== undefined ? resolved[0] : 0.4;
  const ctxEnter = __pRamp(t, 0, Math.max(0.28, Math.min(0.85, firstBeat * 0.85 || 0.45)));
  const tokenProgress = tokens.map((_, i) => __pBeatProgress(t, beats, i, totalSteps, dur, 0.45));
  const emittedCount = tokenProgress.reduce((acc, p) => acc + (p > 0.01 ? 1 : 0), 0);

  const verifyBeat = verifier ? resolved[n] : Infinity;
  const summaryBeat = verifier ? resolved[n + 1] : Infinity;
  const verifySpan = verifier ? Math.max(0.45, Math.min(1.6, (summaryBeat - verifyBeat) * 0.9 || 1.0)) : 1;
  const verifyGlobal = verifier && t >= verifyBeat ? __pRamp(t, verifyBeat, verifyBeat + verifySpan) : 0;
  const summaryEnter = verifier ? __pBeatProgress(t, beats, n + 1, totalSteps, dur, 0.48) : 0;

  const firstRejectedIdx = tokens.findIndex((tk) => tk.state === 'rejected');
  let acceptedCount = 0;
  let resampledCount = 0;
  tokens.forEach((tk, i) => {
    if (tk.state === 'resampled') {
      resampledCount += 1;
    } else if (tk.state === 'accepted' && (firstRejectedIdx < 0 || i < firstRejectedIdx)) {
      acceptedCount += 1;
    }
  });

  const statusTag = !verifier
    ? emittedCount >= n
      ? '草稿完成 · ' + n + ' 格'
      : '逐格生成 ' + emittedCount + '/' + n
    : summaryEnter > 0.2
      ? '验收完成'
      : verifyGlobal > 0
        ? verifier + ' 验收中'
        : emittedCount > 0
          ? producer + ' 起草中'
          : '输入前文';

  ctx.clear(pal.bg);
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  pen.background();
  pen.head(title, statusTag);

  const main = layout.main;
  const portrait = layout.portrait;

  // 计算横竖屏下所有主要模块包围盒（与 computeTokenStreamLayout 严格一致）。
  let contextBox = null;
  let producerBox;
  let verifierBox = null;
  let streamBox;
  let footerBox;
  let tokenBoxes = [];
  let tokenCols = 1;
  let tokenRows = 1;

  if (portrait) {
    const contextH = contextText ? Math.round(68 * u) : 0;
    if (contextText) contextBox = { x: main.x, y: main.y, width: main.width, height: contextH };
    const actorY = contextBox ? contextBox.y + contextBox.height + Math.round(18 * u) : main.y;
    const actorH = Math.round(128 * u);
    const actorGap = Math.round(18 * u);
    producerBox = verifier
      ? { x: main.x, y: actorY, width: (main.width - actorGap) / 2, height: actorH }
      : { x: main.x, y: actorY, width: main.width, height: actorH };
    if (verifier) {
      verifierBox = {
        x: main.x + producerBox.width + actorGap,
        y: actorY,
        width: (main.width - actorGap) / 2,
        height: actorH,
      };
    }
    const footerH = Math.round(124 * u);
    footerBox = { x: main.x, y: main.y + main.height - footerH, width: main.width, height: footerH };
    const streamTop = actorY + actorH + Math.round(20 * u);
    const streamBottom = footerBox.y - Math.round(20 * u);
    const streamH = Math.max(180 * u, streamBottom - streamTop);
    streamBox = { x: main.x, y: streamTop, width: main.width, height: streamH };
    const padX = Math.round(20 * u);
    const padY = Math.round(16 * u);
    const innerX = streamBox.x + padX;
    const innerW = streamBox.width - padX * 2;
    const innerH = Math.max(120 * u, streamBox.height - padY * 2);
    tokenCols = n <= 4 ? 1 : 2;
    tokenRows = Math.ceil(n / tokenCols);
    const colGap = tokenCols === 2 ? Math.round(28 * u) : 0;
    const rowGap = Math.round((tokenRows >= 5 ? 12 : 18) * u);
    const labelHead = Math.round((tokenRows >= 5 ? 26 : 30) * u);
    const cellW = (innerW - colGap * (tokenCols - 1)) / tokenCols;
    const maxCardH = Math.round((n === 1 ? 320 : tokenCols === 1 ? 240 : 210) * u);
    const availPerRow = (innerH - rowGap * (tokenRows - 1)) / tokenRows;
    const cardH = Math.max(44 * u, Math.min(maxCardH, availPerRow - labelHead));
    const totalUsedH = tokenRows * (cardH + labelHead) + (tokenRows - 1) * rowGap;
    const startY = streamBox.y + padY + Math.max(0, (innerH - totalUsedH) / 2) + labelHead;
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
  } else {
    const footerH = Math.round(124 * u);
    const footerGap = Math.round(24 * u);
    footerBox = { x: main.x, y: main.y + main.height - footerH, width: main.width, height: footerH };
    const bodyTop = main.y;
    const bodyH = Math.max(200 * u, footerBox.y - footerGap - bodyTop);
    const leftW = Math.round(main.width * 0.225);
    const leftGap = Math.round(main.width * 0.045);
    const streamX = main.x + leftW + leftGap;
    const streamW = main.x + main.width - streamX;
    streamBox = { x: streamX, y: bodyTop, width: streamW, height: bodyH };
    const contextH = contextText ? Math.round(58 * u) : 0;
    if (contextText) contextBox = { x: main.x, y: bodyTop, width: leftW, height: contextH };
    const actorZoneTop = contextBox ? contextBox.y + contextBox.height + Math.round(30 * u) : bodyTop + Math.round(20 * u);
    const actorZoneH = bodyTop + bodyH - actorZoneTop;
    if (verifier) {
      const gapA = Math.round(22 * u);
      const eachH = Math.min(Math.round(150 * u), Math.max(100 * u, (actorZoneH - gapA) / 2));
      const stackH = eachH * 2 + gapA;
      const startA = actorZoneTop + Math.max(0, (actorZoneH - stackH) / 2);
      producerBox = { x: main.x, y: startA, width: leftW, height: eachH };
      verifierBox = { x: main.x, y: startA + eachH + gapA, width: leftW, height: eachH };
    } else {
      const pH = Math.min(Math.round(192 * u), Math.max(124 * u, actorZoneH * 0.64));
      producerBox = { x: main.x, y: actorZoneTop + Math.max(0, (actorZoneH - pH) / 2), width: leftW, height: pH };
    }
    tokenRows = n <= 5 ? 1 : 2;
    tokenCols = Math.ceil(n / tokenRows);
    const colGap = Math.round((tokenCols >= 5 ? 34 : 46) * u);
    const labelHead = Math.round(36 * u);
    const noteFoot = Math.round(40 * u);
    const rowGap = tokenRows === 2 ? Math.round(24 * u) : 0;
    const rawCardW = (streamW - colGap * (tokenCols - 1)) / tokenCols;
    const cardW = Math.min(Math.round(240 * u), rawCardW);
    const maxCardH = Math.round((tokenRows === 1 ? 160 : 122) * u);
    const availPerRow = (bodyH - rowGap * (tokenRows - 1)) / tokenRows;
    const cardH = Math.max(78 * u, Math.min(maxCardH, availPerRow - labelHead - noteFoot));
    const rowBlockH = labelHead + cardH + noteFoot;
    const totalBlockH = tokenRows * rowBlockH + (tokenRows - 1) * rowGap;
    const blockTop = bodyTop + Math.max(0, (bodyH - totalBlockH) / 2);
    for (let i = 0; i < n; i++) {
      const row = Math.floor(i / tokenCols);
      const col = i % tokenCols;
      const rowCount = row === tokenRows - 1 ? n - row * tokenCols : tokenCols;
      const actualRowW = rowCount * cardW + (rowCount - 1) * colGap;
      const startX = streamX + Math.max(0, (streamW - actualRowW) / 2);
      tokenBoxes.push({
        x: startX + col * (cardW + colGap),
        y: blockTop + row * (rowBlockH + rowGap) + labelHead,
        width: cardW,
        height: cardH,
      });
    }
  }

  // 竖屏下为序列主舞台绘制通栏底板，令画面纵向结构紧凑饱满。
  if (portrait) {
    pen.box(streamBox.x, streamBox.y, streamBox.width, streamBox.height, {
      fill: __pRgba(pal.panel, 0.42),
      stroke: __pRgba(pal.edge, 0.55),
      radius: 22 * u,
      lineWidth: 2 * u,
    });
  }

  // 1. 绘制前文输入栏与信号引导线。
  if (contextBox) {
    g.save();
    g.globalAlpha = 0.25 + 0.75 * ctxEnter;
    pen.box(contextBox.x, contextBox.y, contextBox.width, contextBox.height, {
      fill: pal.panel,
      stroke: pal.edge,
      radius: 14 * u,
      lineWidth: 2 * u,
    });
    pen.text('给定前文 · ' + contextText, contextBox.x + 20 * u, contextBox.y + contextBox.height / 2, {
      size: 28 * u,
      minSize: 24 * u,
      color: pal.muted,
      align: 'left',
      weight: 600,
      maxWidth: contextBox.width - 40 * u,
    });
    const midX = producerBox.x + producerBox.width * 0.5;
    const yStart = contextBox.y + contextBox.height;
    const yEnd = producerBox.y - 6 * u;
    if (yEnd > yStart + 6 * u) {
      pen.line(midX, yStart, midX, yEnd, pal.edge, 3.2 * u);
      if (ctxEnter > 0.05 && ctxEnter < 0.99) {
        pen.dot(midX, __pMix(yStart, yEnd, ctxEnter), 6 * u, pal.accent);
      }
    }
    g.restore();
  }

  // 2. 绘制生成者模块（带芯片引脚装饰与进度刻度灯）。
  const drawChipPins = (b, col) => {
    const pinLen = 8 * u;
    const countX = 5;
    for (let i = 0; i < countX; i++) {
      const px = b.x + b.width * (0.18 + (0.64 * i) / (countX - 1));
      pen.line(px, b.y - pinLen, px, b.y, col, 3 * u);
      pen.line(px, b.y + b.height, px, b.y + b.height + pinLen, col, 3 * u);
    }
  };
  const producerActive = emittedCount > 0 && verifyGlobal < 0.1;
  drawChipPins(producerBox, producerActive ? pal.accent : pal.edge);
  pen.box(producerBox.x, producerBox.y, producerBox.width, producerBox.height, {
    fill: pal.panel,
    stroke: producerActive ? pal.accent : pal.edge,
    radius: 18 * u,
    lineWidth: (producerActive ? 3.2 : 2.2) * u,
  });
  pen.box(
    producerBox.x + 12 * u,
    producerBox.y + 12 * u,
    producerBox.width - 24 * u,
    producerBox.height - 24 * u,
    {
      fill: pal.panelAlt,
      stroke: __pRgba(pal.accent, producerActive ? 0.45 : 0.18),
      radius: 11 * u,
      lineWidth: 1.6 * u,
    },
  );
  pen.text(producer, producerBox.x + producerBox.width / 2, producerBox.y + producerBox.height * 0.4, {
    size: (portrait ? 42 : 40) * u,
    minSize: 28 * u,
    color: pal.ink,
    align: 'center',
    weight: 800,
    maxWidth: producerBox.width - 36 * u,
  });
  const barCount = Math.min(n, 8);
  const barGap = 8 * u;
  const barAreaW = Math.min(producerBox.width - 56 * u, barCount * 30 * u);
  const barW = Math.max(8 * u, (barAreaW - barGap * (barCount - 1)) / barCount);
  const barStartX = producerBox.x + (producerBox.width - (barCount * barW + (barCount - 1) * barGap)) / 2;
  const barY = producerBox.y + producerBox.height * 0.72;
  for (let i = 0; i < barCount; i++) {
    const lit = i < Math.ceil((emittedCount / n) * barCount);
    pen.box(barStartX + i * (barW + barGap), barY, barW, 9 * u, {
      fill: lit ? pal.accent : pal.edge,
      radius: 4.5 * u,
    });
  }

  // 3. 若配置了验证者，绘制验证者模块并在验收阶段高亮。
  if (verifierBox) {
    const vActive = verifyGlobal > 0;
    if (vActive) {
      pen.highlightStroke(verifierBox.x, verifierBox.y, verifierBox.width, verifierBox.height, pal.positive, 18 * u, 3 * u);
    }
    pen.box(verifierBox.x, verifierBox.y, verifierBox.width, verifierBox.height, {
      fill: vActive ? pal.positiveSoft : pal.panel,
      stroke: vActive ? pal.positive : pal.edge,
      radius: 18 * u,
      lineWidth: (vActive ? 3.2 : 2) * u,
    });
    pen.text(verifier, verifierBox.x + verifierBox.width / 2, verifierBox.y + verifierBox.height * 0.38, {
      size: (portrait ? 42 : 40) * u,
      minSize: 28 * u,
      color: vActive ? pal.ink : pal.muted,
      align: 'center',
      weight: 800,
      maxWidth: verifierBox.width - 32 * u,
    });
    pen.text(vActive ? '并行验收' : '等待验收', verifierBox.x + verifierBox.width / 2, verifierBox.y + verifierBox.height * 0.73, {
      size: 28 * u,
      minSize: 24 * u,
      color: vActive ? pal.positive : pal.subtle,
      align: 'center',
      weight: 600,
      maxWidth: verifierBox.width - 32 * u,
    });
  }

  // 横屏从生成者指向首个 token 的主输入箭头。
  if (!portrait && tokenBoxes[0]) {
    const first = tokenBoxes[0];
    const ax1 = producerBox.x + producerBox.width + 12 * u;
    const ax2 = first.x - 14 * u;
    const ay = producerBox.y + producerBox.height / 2;
    if (ax2 > ax1 + 12 * u) {
      pen.arrow(ax1, ay, ax2, ay, emittedCount > 0 ? pal.accent : pal.edge, 4 * u, 13 * u);
    }
  }

  // 4. 绘制每个 token 格位、卡片、因果箭头与验收状态徽章。
  const tokenPrimarySz = (portrait ? (tokenCols === 1 ? 52 : tokenRows <= 4 ? 48 : 40) : tokenRows === 1 ? 48 : 42) * u;
  for (let i = 0; i < n; i++) {
    const tk = tokens[i];
    const box = tokenBoxes[i];
    const reveal = tokenProgress[i];

    // 验收阶段按序给每个 token 计算独立扫描进度。
    const stepDelay = verifier ? (i / Math.max(1, n)) * 0.65 : 1;
    const verifyP = verifier && verifyGlobal > 0 ? __pRamp(verifyGlobal, stepDelay, stepDelay + 0.35) : 0;
    const isAfterReject = firstRejectedIdx >= 0 && i > firstRejectedIdx && tk.state !== 'resampled';

    // 槽位顶标签与底座虚框。
    const slotLabel = '第 ' + (i + 1) + ' 格';
    pen.text(slotLabel, box.x + box.width / 2, box.y - (portrait ? (tokenRows >= 5 ? 14 : 16) : 18) * u, {
      size: 24 * u,
      minSize: 24 * u,
      color: reveal > 0 ? pal.muted : pal.subtle,
      align: 'center',
      weight: 600,
    });
    pen.box(box.x, box.y, box.width, box.height, {
      fill: __pRgba(pal.panel, 0.48),
      stroke: __pRgba(pal.edge, 0.55),
      radius: 14 * u,
      lineWidth: 1.8 * u,
    });

    if (reveal > 0) {
      const slide = (1 - __pEaseOutCubic(reveal)) * (portrait ? 16 : 22) * u;
      const drawX = portrait ? box.x : box.x - slide;
      const drawY = portrait ? box.y - slide * 0.6 : box.y;

      // 计算当前视觉语义色（草稿 -> 验收通过 / 拒绝 / 作废 / 补采）。
      let cardFill = pal.accentSoft;
      let cardStroke = pal.accent;
      let textColor = pal.ink;
      let cardAlpha = reveal;
      let badgeSymbol = '';
      let badgeColor = '';

      const applyState = verifier ? verifyP > 0.35 : tk.state !== 'draft';
      if (applyState) {
        if (isAfterReject) {
          cardFill = pal.panel;
          cardStroke = pal.edge;
          textColor = pal.subtle;
          cardAlpha = reveal * (1 - 0.58 * (verifier ? verifyP : 1));
          badgeSymbol = '作废';
          badgeColor = pal.subtle;
        } else if (tk.state === 'accepted') {
          cardFill = pal.positiveSoft;
          cardStroke = pal.positive;
          badgeSymbol = '✓';
          badgeColor = pal.positive;
        } else if (tk.state === 'rejected') {
          cardFill = pal.negativeSoft;
          cardStroke = pal.negative;
          badgeSymbol = '✗';
          badgeColor = pal.negative;
        } else if (tk.state === 'resampled') {
          cardFill = pal.infoSoft;
          cardStroke = pal.info;
          badgeSymbol = '补采';
          badgeColor = pal.info;
        }
      }

      // 可选短注释：含 verifier 时在验收扫到该格后再显示（避免起草期剧透）；无 verifier 时随 token 一起显示。
      const noteAlpha = verifier ? (verifyP > 0.35 ? __pClamp((verifyP - 0.35) / 0.45, 0, 1) * (isAfterReject ? 0.65 : 1) : 0) : cardAlpha;
      const showInlinePortraitNote = portrait && Boolean(tk.note) && box.height >= 136 * u;

      g.save();
      g.globalAlpha = cardAlpha;
      pen.box(drawX, drawY, box.width, box.height, {
        fill: cardFill,
        stroke: cardStroke,
        radius: 16 * u,
        lineWidth: 3 * u,
      });
      pen.text(tk.text, drawX + box.width / 2, drawY + box.height * (showInlinePortraitNote ? 0.42 : 0.5), {
        size: tokenPrimarySz,
        minSize: 24 * u,
        color: textColor,
        align: 'center',
        weight: 800,
        maxWidth: box.width - 32 * u,
      });

      // 被拒绝之后的后续草稿加斜划删除线。
      if (applyState && isAfterReject) {
        pen.line(
          drawX + box.width * 0.16,
          drawY + box.height * 0.78,
          drawX + box.width * 0.84,
          drawY + box.height * 0.22,
          pal.negative,
          4 * u,
        );
      }

      // 右上角验收徽章（✓ / ✗ / 补采 / 作废）。
      if (badgeSymbol && badgeColor) {
        g.save();
        if (isAfterReject) g.globalAlpha = Math.max(cardAlpha, 0.78);
        const isIcon = badgeSymbol.length === 1;
        const bw = (isIcon ? 38 : 74) * u;
        const bh = 34 * u;
        const bx = drawX + box.width - bw - 8 * u;
        const by = drawY + 8 * u;
        pen.box(bx, by, bw, bh, {
          fill: badgeColor,
          radius: bh / 2,
        });
        pen.text(badgeSymbol, bx + bw / 2, by + bh / 2, {
          size: 24 * u,
          minSize: 24 * u,
          color: pal.dark ? '#08111c' : '#ffffff',
          align: 'center',
          weight: 800,
        });
        g.restore();
      }
      g.restore();

      if (showInlinePortraitNote && noteAlpha > 0.01) {
        g.save();
        g.globalAlpha = noteAlpha;
        pen.text(tk.note, drawX + box.width / 2, drawY + box.height * 0.78, {
          size: 28 * u,
          minSize: 24 * u,
          color: applyState && tk.state === 'rejected' ? pal.negative : pal.muted,
          align: 'center',
          weight: 600,
          maxWidth: box.width - 28 * u,
        });
        g.restore();
      }

      if (tk.note && !portrait && noteAlpha > 0.01) {
        g.save();
        g.globalAlpha = noteAlpha;
        pen.text(tk.note, box.x + box.width / 2, box.y + box.height + 22 * u, {
          size: 28 * u,
          minSize: 24 * u,
          color: applyState && tk.state === 'rejected' ? pal.negative : pal.muted,
          align: 'center',
          weight: 600,
          maxWidth: box.width + 20 * u,
        });
        g.restore();
      }
    }

    // 因果箭头连接相邻 token。
    if (i < n - 1 && reveal > 0.35) {
      const nextBox = tokenBoxes[i + 1];
      const sameRow = Math.abs(box.y - nextBox.y) < 4;
      const reach = __pClamp((reveal - 0.35) / 0.5, 0, 1);
      const arrowCol = verifyP > 0.35 && isAfterReject ? pal.edge : pal.accent;
      if (sameRow && nextBox.x > box.x + box.width + 10 * u) {
        const x1 = box.x + box.width + 6 * u;
        const x2 = __pMix(x1, nextBox.x - 8 * u, reach);
        const cy = box.y + box.height / 2;
        if (x2 > x1 + 6 * u) pen.arrow(x1, cy, x2, cy, arrowCol, 3.6 * u, 10 * u);
      } else if (portrait && tokenCols === 1 && nextBox.y > box.y + box.height + 26 * u) {
        const cx = box.x + box.width / 2;
        const y1 = box.y + box.height + 4 * u;
        const y2 = __pMix(y1, nextBox.y - 30 * u, reach);
        if (y2 > y1 + 4 * u) pen.arrow(cx, y1, cx, y2, arrowCol, 3.2 * u, 9 * u);
      }
    }
  }

  // 5. 底部单步计时刻度条 / 最终验收汇总栏（严格位于安全区内，绝不触碰字幕区）。
  const showSummary = verifier && summaryEnter > 0.01;
  if (!showSummary || summaryEnter < 0.99) {
    g.save();
    g.globalAlpha = showSummary ? 1 - summaryEnter : 1;
    pen.box(footerBox.x, footerBox.y, footerBox.width, footerBox.height, {
      fill: pal.panel,
      stroke: pal.edge,
      radius: 18 * u,
      lineWidth: 2 * u,
    });
    const labelW = portrait ? 156 * u : 180 * u;
    const rightStatW = portrait ? 176 * u : 220 * u;
    const trackX0 = footerBox.x + labelW;
    const trackX1 = footerBox.x + footerBox.width - rightStatW;
    const baseY = footerBox.y + footerBox.height * 0.58;
    const peakH = footerBox.height * 0.32;
    pen.text('单步计时', footerBox.x + 22 * u, footerBox.y + footerBox.height * 0.5, {
      size: 28 * u,
      minSize: 24 * u,
      color: pal.muted,
      align: 'left',
      weight: 700,
    });
    pen.line(trackX0, baseY, trackX1, baseY, pal.edge, 2.5 * u);
    const segW = (trackX1 - trackX0) / n;
    for (let i = 0; i < n; i++) {
      const p = tokenProgress[i];
      const sx = trackX0 + i * segW;
      if (p > 0) {
        const pts = [
          [sx + segW * 0.06, baseY],
          [sx + segW * 0.24, baseY],
          [sx + segW * 0.34, baseY - peakH],
          [sx + segW * 0.56, baseY - peakH],
          [sx + segW * 0.66, baseY],
          [sx + segW * 0.94, baseY],
        ];
        for (let j = 0; j < pts.length - 1; j++) {
          const q = __pClamp(p * 5 - j, 0, 1);
          if (q > 0) {
            pen.line(
              pts[j][0],
              pts[j][1],
              __pMix(pts[j][0], pts[j + 1][0], q),
              __pMix(pts[j][1], pts[j + 1][1], q),
              pal.warning,
              3.5 * u,
            );
          }
        }
        if (p > 0.2 && p < 0.95) pen.dot(sx + segW * 0.45, baseY - peakH, 6 * u, pal.warning);
      }
      pen.text('t' + (i + 1), sx + segW * 0.48, footerBox.y + footerBox.height * 0.82, {
        size: 24 * u,
        minSize: 24 * u,
        color: p > 0.5 ? pal.warning : pal.subtle,
        align: 'center',
        weight: 600,
        maxWidth: Math.max(24 * u, segW - 4 * u),
      });
    }
    pen.text(emittedCount + ' / ' + n + ' 步', trackX1 + rightStatW * 0.5, footerBox.y + footerBox.height * 0.5, {
      size: 40 * u,
      minSize: 28 * u,
      color: pal.warning,
      align: 'center',
      weight: 800,
      maxWidth: rightStatW - 18 * u,
    });
    g.restore();
  }

  if (showSummary) {
    g.save();
    g.globalAlpha = summaryEnter;
    const summaryText =
      resampledCount > 0
        ? '通过 ' + acceptedCount + ' 个 + 补 ' + resampledCount + ' 个'
        : '通过 ' + acceptedCount + ' 个';
    pen.highlightStroke(footerBox.x, footerBox.y, footerBox.width, footerBox.height, pal.positive, 18 * u, 3 * u);
    pen.box(footerBox.x, footerBox.y, footerBox.width, footerBox.height, {
      fill: pal.positiveSoft,
      stroke: pal.positive,
      radius: 18 * u,
      lineWidth: 2.8 * u,
    });
    const tagW = portrait ? 164 * u : 178 * u;
    const tagH = 50 * u;
    pen.chip('本轮汇总', footerBox.x + 24 * u, footerBox.y + (footerBox.height - tagH) / 2, tagW, tagH, {
      fill: pal.positive,
      stroke: pal.positive,
      color: pal.dark ? '#08111c' : '#ffffff',
      fontSize: 26 * u,
      minSize: 24 * u,
      radius: tagH / 2,
      weight: 800,
    });
    pen.text(summaryText, footerBox.x + tagW + 46 * u, footerBox.y + footerBox.height / 2, {
      size: (portrait ? 42 : 44) * u,
      minSize: 28 * u,
      color: pal.ink,
      align: 'left',
      weight: 800,
      maxWidth: footerBox.width - tagW - 72 * u,
    });
    g.restore();
  }

  g.restore();
}
