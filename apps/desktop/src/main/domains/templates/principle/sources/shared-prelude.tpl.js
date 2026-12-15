// === Linetest 原理模板共享底座（自动注入，严禁引入挂钟或随机数） ===
const __pClamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const __pMix = (a, b, p) => a + (b - a) * p;
function __pRamp(t, a, b) {
  if (b <= a) return t >= a ? 1 : 0;
  const p = __pClamp((t - a) / (b - a), 0, 1);
  return p * p * (3 - 2 * p);
}
function __pEaseOutCubic(p) {
  const u = 1 - __pClamp(p, 0, 1);
  return 1 - u * u * u;
}
function __pClipDurationSec(ctx) {
  const num = ctx.fps && ctx.fps.numerator > 0 ? ctx.fps.numerator : 30;
  const den = ctx.fps && ctx.fps.denominator > 0 ? ctx.fps.denominator : 1;
  const total = typeof ctx.totalFrames === 'number' && ctx.totalFrames > 0 ? ctx.totalFrames : 180;
  return Math.max(0.5, (total * den) / num);
}
function __pClipTimeSec(ctx) {
  if (typeof ctx.timeSec === 'number' && Number.isFinite(ctx.timeSec)) return Math.max(0, ctx.timeSec);
  return __pClamp(ctx.progress || 0, 0, 1) * __pClipDurationSec(ctx);
}
function __pResolveBeats(beats, stepCount, durationSec) {
  const n = Math.max(1, Math.floor(stepCount));
  const dur = Math.max(0.5, Number.isFinite(durationSec) ? durationSec : 6);
  const out = [];
  if (Array.isArray(beats) && beats.length > 0) {
    const take = Math.min(beats.length, n);
    for (let i = 0; i < take; i++) {
      const val = Number(beats[i]);
      const prev = i > 0 ? out[i - 1] : 0;
      out.push(Number.isFinite(val) ? Math.max(prev, val) : prev);
    }
    if (out.length < n) {
      const rem = n - out.length;
      const last = out[out.length - 1] || 0;
      const endTarget = Math.max(last + rem * 0.45, dur * 0.86);
      const step = (endTarget - last) / (rem + 1);
      for (let k = 1; k <= rem; k++) out.push(last + step * k);
    }
    return out;
  }
  const start = dur * 0.06;
  const end = dur * 0.84;
  if (n === 1) return [start];
  const span = Math.max(0.2, end - start);
  for (let i = 0; i < n; i++) out.push(start + (span * i) / n);
  return out;
}
function __pBeatProgress(timeSec, beats, index, stepCount, durationSec, fadeSec = 0.42) {
  const resolved = __pResolveBeats(beats, stepCount, durationSec);
  const start = resolved[index];
  if (start === undefined || timeSec < start) return 0;
  const next = resolved[index + 1] !== undefined ? resolved[index + 1] : Math.max(start + fadeSec, durationSec);
  const gap = Math.max(0.14, next - start);
  const span = Math.min(fadeSec, gap * 0.78);
  return __pRamp(timeSec, start, start + span);
}
function __pParseHex(hex, fb) {
  const clean = typeof hex === 'string' ? hex.trim().replace(/^#/, '') : '';
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return [r, g, b];
  }
  if (clean.length >= 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return [r, g, b];
  }
  return fb;
}
function __pMixHex(a, b, ratio) {
  const ca = __pParseHex(a, [11, 16, 27]);
  const cb = __pParseHex(b, [248, 250, 252]);
  const p = __pClamp(ratio, 0, 1);
  const ch = (v) => Math.round(__pClamp(v, 0, 255)).toString(16).padStart(2, '0');
  return '#' + ch(ca[0] + (cb[0] - ca[0]) * p) + ch(ca[1] + (cb[1] - ca[1]) * p) + ch(ca[2] + (cb[2] - ca[2]) * p);
}
function __pRgba(hex, alpha) {
  const c = __pParseHex(hex, [56, 189, 248]);
  return 'rgba(' + c[0] + ', ' + c[1] + ', ' + c[2] + ', ' + __pClamp(alpha, 0, 1).toFixed(3) + ')';
}
function __pDeriveTheme(theme) {
  const bg = (theme && theme.background) || '#0b101b';
  const ink = (theme && theme.foreground) || '#f8fafc';
  const accent = (theme && theme.accent) || '#38bdf8';
  const rgb = __pParseHex(bg, [11, 16, 27]);
  const luma = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
  const dark = luma < 0.46;
  const positive = dark ? '#4ade80' : '#15803d';
  const negative = dark ? '#fb7185' : '#dc2626';
  const warning = dark ? '#fbbf24' : '#b45309';
  const info = dark ? '#60a5fa' : '#2563eb';
  const fontFamily =
    theme && theme.fontFamily
      ? theme.fontFamily + ', "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
      : '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
  return {
    dark,
    bg,
    bgTop: dark ? __pMixHex(bg, accent, 0.08) : __pMixHex(bg, '#ffffff', 0.35),
    bgBottom: dark ? __pMixHex(bg, '#04070d', 0.32) : __pMixHex(bg, ink, 0.03),
    ink,
    muted: __pMixHex(bg, ink, dark ? 0.68 : 0.62),
    subtle: __pMixHex(bg, ink, dark ? 0.44 : 0.46),
    accent,
    accentSoft: __pRgba(accent, dark ? 0.16 : 0.12),
    accentBorder: __pRgba(accent, dark ? 0.82 : 0.74),
    panel: dark ? __pMixHex(bg, '#dbeafe', 0.085) : __pMixHex(bg, '#ffffff', 0.72),
    panelAlt: dark ? __pMixHex(bg, '#dbeafe', 0.14) : __pMixHex(bg, ink, 0.055),
    edge: __pMixHex(bg, ink, dark ? 0.28 : 0.22),
    positive,
    positiveSoft: __pRgba(positive, dark ? 0.17 : 0.11),
    negative,
    negativeSoft: __pRgba(negative, dark ? 0.17 : 0.11),
    warning,
    warningSoft: __pRgba(warning, dark ? 0.18 : 0.12),
    info,
    infoSoft: __pRgba(info, dark ? 0.18 : 0.11),
    fontFamily,
  };
}
const __pSubReserveRatio16x9 = __LT_SUB_RESERVE_16X9__;
const __pSubReserveRatio9x16 = __LT_SUB_RESERVE_9X16__;
const __pSubGapAt1080 = __LT_SUB_GAP_AT_1080__;
const __pStageDipSec = __LT_STAGE_DIP_SEC__;
const __pStageDipOutEndRatio = __LT_STAGE_DIP_OUT_END_RATIO__;
const __pStageDipInStartRatio = __LT_STAGE_DIP_IN_START_RATIO__;
function __pLayout(width, height) {
  const portrait = height > width;
  const unit = Math.min(width, height) / 1080;
  const padLeft = width * (portrait ? 0.06 : 0.058);
  const padRight = width * (portrait ? 0.12 : 0.058);
  const padTop = height * (portrait ? 0.06 : 0.055);
  const subRatio = portrait ? __pSubReserveRatio9x16 : __pSubReserveRatio16x9;
  const subtitleGapPx = __pSubGapAt1080 * unit;
  const subtitleReservePx = height * subRatio + subtitleGapPx;
  const subtitleTopPx = Math.max(0, height - height * subRatio);
  const safe = {
    x: padLeft,
    y: padTop,
    width: width - padLeft - padRight,
    height: Math.max(80, height - padTop - subtitleReservePx),
  };
  const headerH = portrait ? height * 0.068 : height * 0.09;
  const headerGap = portrait ? height * 0.018 : height * 0.022;
  const header = { x: safe.x, y: safe.y, width: safe.width, height: headerH };
  const mainY = header.y + header.height + headerGap;
  const main = { x: safe.x, y: mainY, width: safe.width, height: Math.max(40, safe.y + safe.height - mainY) };
  return { width, height, portrait, unit, subtitleTopPx, subtitleGapPx, subtitleReservePx, safe, header, main };
}
function __pParseMath(source) {
  const runs = [];
  let buf = '';
  const flush = () => {
    if (buf) {
      runs.push({ kind: 'text', value: buf });
      buf = '';
    }
  };
  const readGroup = (src, pos) => {
    if (pos >= src.length) return ['', pos];
    if (src[pos] === '{') {
      let depth = 1;
      let i = pos + 1;
      while (i < src.length && depth > 0) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}') depth--;
        i++;
      }
      if (depth === 0) return [src.slice(pos + 1, i - 1), i];
      return [src.slice(pos + 1), src.length];
    }
    const ch = Array.from(src.slice(pos))[0] || '';
    return [ch, pos + ch.length];
  };
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if ((ch === '^' || ch === '_') && i + 1 < source.length) {
      flush();
      let sup;
      let sub;
      while (i < source.length && (source[i] === '^' || source[i] === '_')) {
        const marker = source[i];
        const pair = readGroup(source, i + 1);
        if (marker === '^') sup = sup ? sup + pair[0] : pair[0];
        else sub = sub ? sub + pair[0] : pair[0];
        i = pair[1];
      }
      runs.push({ kind: 'script', sup, sub });
      continue;
    }
    buf += ch;
    i++;
  }
  flush();
  return runs;
}
function __pScriptKerningTrim(g, prevText, baseSize, weight, family) {
  if (!prevText || /\s$/.test(prevText)) return 0;
  g.font = weight + ' ' + Math.round(baseSize) + 'px ' + family;
  const m = g.measureText(prevText);
  if (typeof m.actualBoundingBoxRight === 'number' && Number.isFinite(m.actualBoundingBoxRight) && m.actualBoundingBoxRight > 0) {
    const trailing = m.width - m.actualBoundingBoxRight;
    if (trailing > baseSize * 0.02) {
      return Math.min(m.width * 0.42, Math.max(0, trailing - baseSize * 0.025));
    }
  }
  return baseSize * 0.04;
}
function __pMeasureMath(g, runs, baseSize, weight, family) {
  const scriptSize = Math.max(12, Math.round(baseSize * 0.56));
  let total = 0;
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    if (run.kind === 'text') {
      g.font = weight + ' ' + Math.round(baseSize) + 'px ' + family;
      total += g.measureText(run.value).width;
    } else {
      const prev = i > 0 ? runs[i - 1] : null;
      if (prev && prev.kind === 'text') {
        total -= __pScriptKerningTrim(g, prev.value, baseSize, weight, family);
      }
      g.font = weight + ' ' + scriptSize + 'px ' + family;
      const wSup = run.sup ? g.measureText(run.sup).width : 0;
      const wSub = run.sub ? g.measureText(run.sub).width : 0;
      total += Math.max(wSup, wSub) + baseSize * 0.015;
    }
  }
  return Math.max(0, total);
}
function __pDrawMath(g, str, cx, cy, baseSize, maxWidth, color, weight, family, align) {
  const runs = __pParseMath(String(str));
  let fs = baseSize;
  const rawW = __pMeasureMath(g, runs, fs, weight, family);
  if (maxWidth > 0 && rawW > maxWidth && rawW > 0) {
    fs = Math.max(16, Math.floor((fs * maxWidth) / rawW));
  }
  const drawW = __pMeasureMath(g, runs, fs, weight, family);
  const scriptSize = Math.max(12, Math.round(fs * 0.56));
  let x = align === 'left' ? cx : align === 'right' ? cx - drawW : cx - drawW / 2;
  g.fillStyle = color;
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    if (run.kind === 'text') {
      g.font = weight + ' ' + Math.round(fs) + 'px ' + family;
      g.fillText(run.value, x, cy);
      x += g.measureText(run.value).width;
    } else {
      const prev = i > 0 ? runs[i - 1] : null;
      if (prev && prev.kind === 'text') {
        x -= __pScriptKerningTrim(g, prev.value, fs, weight, family);
      }
      g.font = weight + ' ' + scriptSize + 'px ' + family;
      const wSup = run.sup ? g.measureText(run.sup).width : 0;
      const wSub = run.sub ? g.measureText(run.sub).width : 0;
      if (run.sup) g.fillText(run.sup, x, cy - fs * 0.3);
      if (run.sub) g.fillText(run.sub, x, cy + fs * 0.28);
      x += Math.max(wSup, wSub) + fs * 0.015;
    }
  }
  return drawW;
}
function __pEstimateMathEm(text) {
  const runs = __pParseMath(String(text));
  const charEm = (s) => {
    let w = 0;
    for (const ch of s) {
      const code = ch.codePointAt(0) || 0;
      if (code >= 0x2e80) w += 1.02;
      else if (ch === ' ') w += 0.32;
      else w += 0.6;
    }
    return w;
  };
  let em = 0;
  for (const r of runs) {
    if (r.kind === 'text') em += charEm(r.value);
    else em += Math.max(charEm(r.sup || ''), charEm(r.sub || '')) * 0.58;
  }
  return Math.max(0.8, em);
}
function __pResolveStageAtTime(stages, timeSec, clipDurationSec, dipSec) {
  const count = stages.length;
  const dur = Math.max(0.5, Number.isFinite(clipDurationSec) ? clipDurationSec : 6);
  const t = Math.max(0, Number.isFinite(timeSec) ? timeSec : 0);
  if (count <= 1) {
    const start0 = stages[0] ? Number(stages[0].at) || 0 : 0;
    const local0 = Math.max(0, t - start0);
    const dur0 = Math.max(0.5, dur - start0);
    return {
      activeIndex: 0,
      activeLocalTimeSec: local0,
      activeDurationSec: dur0,
      visibleIndex: 0,
      visibleLocalTimeSec: local0,
      visibleDurationSec: dur0,
      phase: 'steady',
      alpha: 1,
    };
  }
  let activeIndex = 0;
  for (let i = 1; i < count; i++) {
    if (t >= Number(stages[i].at)) activeIndex = i;
  }
  const stageDur = (idx) => {
    const start = Number(stages[idx].at) || 0;
    const end = idx + 1 < count ? Number(stages[idx + 1].at) : Math.max(start + 0.5, dur);
    return Math.max(0.5, end - start);
  };
  const activeStart = Number(stages[activeIndex].at) || 0;
  const activeDurationSec = stageDur(activeIndex);
  const activeLocalTimeSec = Math.max(0, t - activeStart);
  if (activeIndex > 0 && dipSec > 0) {
    const prevIdx = activeIndex - 1;
    const prevStart = Number(stages[prevIdx].at) || 0;
    const prevDur = Math.max(0.05, activeStart - prevStart);
    const dipDur = Math.min(dipSec, Math.max(0.05, Math.min(prevDur, activeDurationSec) * 0.5));
    const elapsed = t - activeStart;
    if (elapsed >= 0 && elapsed < dipDur) {
      const fadeOutEnd = dipDur * __pStageDipOutEndRatio;
      const fadeInStart = dipDur * __pStageDipInStartRatio;
      if (elapsed < fadeOutEnd) {
        const outAlpha = 1 - __pRamp(elapsed, 0, fadeOutEnd);
        if (outAlpha > 0.001) {
          return {
            activeIndex,
            activeLocalTimeSec,
            activeDurationSec,
            visibleIndex: prevIdx,
            visibleLocalTimeSec: Math.max(0, activeStart - prevStart),
            visibleDurationSec: stageDur(prevIdx),
            phase: 'fade_out',
            alpha: outAlpha,
          };
        }
        return {
          activeIndex,
          activeLocalTimeSec,
          activeDurationSec,
          visibleIndex: null,
          visibleLocalTimeSec: 0,
          visibleDurationSec: 0.5,
          phase: 'dip_floor',
          alpha: 0,
        };
      }
      if (elapsed <= fadeInStart) {
        return {
          activeIndex,
          activeLocalTimeSec,
          activeDurationSec,
          visibleIndex: null,
          visibleLocalTimeSec: 0,
          visibleDurationSec: 0.5,
          phase: 'dip_floor',
          alpha: 0,
        };
      }
      const inAlpha = __pRamp(elapsed, fadeInStart, dipDur);
      if (inAlpha <= 0.001) {
        return {
          activeIndex,
          activeLocalTimeSec,
          activeDurationSec,
          visibleIndex: null,
          visibleLocalTimeSec: 0,
          visibleDurationSec: 0.5,
          phase: 'dip_floor',
          alpha: 0,
        };
      }
      return {
        activeIndex,
        activeLocalTimeSec,
        activeDurationSec,
        visibleIndex: activeIndex,
        visibleLocalTimeSec: activeLocalTimeSec,
        visibleDurationSec: activeDurationSec,
        phase: 'fade_in',
        alpha: inAlpha,
      };
    }
  }
  return {
    activeIndex,
    activeLocalTimeSec,
    activeDurationSec,
    visibleIndex: activeIndex,
    visibleLocalTimeSec: activeLocalTimeSec,
    visibleDurationSec: activeDurationSec,
    phase: 'steady',
    alpha: 1,
  };
}
let __pStageBuf = null;
let __pSkipStageBackground = false;
function __pCreateAlphaFallbackCtx(base, layerAlpha) {
  const stack = [1];
  let localAlpha = 1;
  base.globalAlpha = layerAlpha;
  return {
    get fillStyle() { return base.fillStyle; },
    set fillStyle(v) { base.fillStyle = v; },
    get strokeStyle() { return base.strokeStyle; },
    set strokeStyle(v) { base.strokeStyle = v; },
    get lineWidth() { return base.lineWidth; },
    set lineWidth(v) { base.lineWidth = v; },
    get lineCap() { return base.lineCap; },
    set lineCap(v) { base.lineCap = v; },
    get lineJoin() { return base.lineJoin; },
    set lineJoin(v) { base.lineJoin = v; },
    get font() { return base.font; },
    set font(v) { base.font = v; },
    get textAlign() { return base.textAlign; },
    set textAlign(v) { base.textAlign = v; },
    get textBaseline() { return base.textBaseline; },
    set textBaseline(v) { base.textBaseline = v; },
    get globalAlpha() { return localAlpha; },
    set globalAlpha(v) {
      localAlpha = __pClamp(Number(v), 0, 1);
      base.globalAlpha = localAlpha * layerAlpha;
    },
    save() {
      stack.push(localAlpha);
      base.save();
    },
    restore() {
      base.restore();
      localAlpha = stack.length > 1 ? stack.pop() : 1;
      base.globalAlpha = localAlpha * layerAlpha;
    },
    beginPath() { base.beginPath(); },
    closePath() { if (base.closePath) base.closePath(); },
    moveTo(x, y) { base.moveTo(x, y); },
    lineTo(x, y) { base.lineTo(x, y); },
    arc(x, y, r, a0, a1) { base.arc(x, y, r, a0, a1); },
    roundRect(x, y, w, h, r) { base.roundRect(x, y, w, h, r); },
    fillRect(x, y, w, h) { base.fillRect(x, y, w, h); },
    clearRect() {},
    fill() { base.fill(); },
    stroke() { base.stroke(); },
    setLineDash(d) { base.setLineDash(d); },
    measureText(s) { return base.measureText(s); },
    fillText(s, x, y, mw) {
      if (mw !== undefined) base.fillText(s, x, y, mw);
      else base.fillText(s, x, y);
    },
    createLinearGradient(x0, y0, x1, y1) { return base.createLinearGradient(x0, y0, x1, y1); },
    createRadialGradient(x0, y0, r0, x1, y1, r1) { return base.createRadialGradient(x0, y0, r0, x1, y1, r1); },
  };
}
function __pRenderWithStages(ctx, renderSingle) {
  const rawStages = ctx && ctx.props && Array.isArray(ctx.props.stages) ? ctx.props.stages : null;
  if (!rawStages || rawStages.length === 0) {
    return renderSingle(ctx);
  }
  const clipDur = __pClipDurationSec(ctx);
  const t = __pClipTimeSec(ctx);
  const st = __pResolveStageAtTime(rawStages, t, clipDur, __pStageDipSec);
  const fpsNum = ctx.fps && ctx.fps.numerator > 0 ? ctx.fps.numerator : 30;
  const fpsDen = ctx.fps && ctx.fps.denominator > 0 ? ctx.fps.denominator : 1;
  const buildStageCtx = (stageIdx, localTimeSec, stageDurSec, overrideCtx2d, overrideClear) => {
    const localTotalFrames = Math.max(1, Math.round((stageDurSec * fpsNum) / fpsDen));
    const localProgress = __pClamp(localTimeSec / Math.max(0.001, stageDurSec), 0, 1);
    return {
      ctx2d: overrideCtx2d || ctx.ctx2d,
      clear: overrideClear || ctx.clear,
      drawIcon: ctx.drawIcon,
      icons: ctx.icons,
      frameIndex: ctx.frameIndex,
      localFrame: Math.max(0, Math.round((localTimeSec * fpsNum) / fpsDen)),
      totalFrames: localTotalFrames,
      progress: localProgress,
      timeSec: localTimeSec,
      width: ctx.width,
      height: ctx.height,
      fps: ctx.fps,
      theme: ctx.theme,
      props: rawStages[stageIdx].props,
      motion: ctx.motion,
      rand: ctx.rand,
      assets: ctx.assets,
    };
  };
  if (st.phase === 'steady' || (st.visibleIndex !== null && st.alpha >= 0.999)) {
    const idx = st.visibleIndex !== null ? st.visibleIndex : st.activeIndex;
    return renderSingle(buildStageCtx(idx, st.visibleLocalTimeSec, st.visibleDurationSec));
  }
  // Dip 过渡窗口：先在主画布全不透明绘制稳定底板（保持背景不动、绝不闪黑），
  // 任意时刻至多仅绘制一个阶段的前景（前半旧阶段定格淡出、谷底仅留底板、后半新阶段缓动淡入）。
  const pal = __pDeriveTheme(ctx.theme);
  const layout = __pLayout(ctx.width, ctx.height);
  ctx.clear(pal.bg);
  ctx.ctx2d.save();
  __pCreatePen(ctx.ctx2d, pal, layout).background();
  ctx.ctx2d.restore();
  if (st.visibleIndex === null || st.alpha <= 0.001) {
    return;
  }
  const alpha = st.alpha;
  const noopClear = () => {};
  if (typeof OffscreenCanvas === 'function' && typeof ctx.ctx2d.drawImage === 'function') {
    if (!__pStageBuf || __pStageBuf.width !== ctx.width || __pStageBuf.height !== ctx.height) {
      __pStageBuf = new OffscreenCanvas(ctx.width, ctx.height);
    }
    const bg = __pStageBuf.getContext('2d');
    if (bg) {
      bg.setTransform(1, 0, 0, 1, 0, 0);
      bg.clearRect(0, 0, ctx.width, ctx.height);
      bg.save();
      __pSkipStageBackground = true;
      try {
        renderSingle(
          buildStageCtx(st.visibleIndex, st.visibleLocalTimeSec, st.visibleDurationSec, bg, noopClear),
        );
      } finally {
        __pSkipStageBackground = false;
      }
      bg.restore();
      ctx.ctx2d.save();
      ctx.ctx2d.globalAlpha = alpha;
      ctx.ctx2d.drawImage(__pStageBuf, 0, 0);
      ctx.ctx2d.restore();
      return;
    }
  }
  ctx.ctx2d.save();
  const alphaCtx = __pCreateAlphaFallbackCtx(ctx.ctx2d, alpha);
  __pSkipStageBackground = true;
  try {
    renderSingle(
      buildStageCtx(st.visibleIndex, st.visibleLocalTimeSec, st.visibleDurationSec, alphaCtx, noopClear),
    );
  } finally {
    __pSkipStageBackground = false;
  }
  ctx.ctx2d.restore();
}
function __pMeasurePrincipleElements(ctx) {
  const layout = __pLayout(ctx.width, ctx.height);
  // 原理模板底座始终整幅绘制不透明主题底板（含 dip 谷底），上报为 opaqueBackdrop 供排版检查识别对下层的完全遮蔽。
  const backdrop = {
    id: 'principle_backdrop',
    box: { x: 0, y: 0, width: ctx.width, height: ctx.height },
    opaqueBackdrop: true,
  };
  const rawStages = ctx && ctx.props && Array.isArray(ctx.props.stages) ? ctx.props.stages : null;
  if (!rawStages || rawStages.length === 0) {
    return [
      backdrop,
      { id: 'principle_header', box: layout.header },
      { id: 'principle_main', box: layout.main },
    ];
  }
  const clipDur = __pClipDurationSec(ctx);
  const t = __pClipTimeSec(ctx);
  const st = __pResolveStageAtTime(rawStages, t, clipDur, __pStageDipSec);
  // Dip 过渡谷底（alpha=0）仅剩底板无可见前景；淡出/淡入期仅上报当前唯一可见阶段的内容框。
  if (st.visibleIndex === null || st.alpha <= 0.001) {
    return [backdrop];
  }
  const prefix = 'principle_stage_' + st.visibleIndex;
  return [
    backdrop,
    { id: prefix + '_header', box: layout.header },
    { id: prefix + '_main', box: layout.main },
  ];
}
const __pWrapNoStart = '__LT_WRAP_NO_START__';
const __pWrapNoEnd = '__LT_WRAP_NO_END__';
function __pWrapTextLines(source, maxWidth, measureWidth) {
  const str = String(source || '');
  if (!str) return [];
  const limit = Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : 0;
  const eps = 1e-6;
  const isCore = (ch) => /[A-Za-z0-9\u0391-\u03c9_]/.test(ch);
  const isSuffix = (ch) => ch === '%' || ch === '‰' || ch === '°' || ch === '℃' || ch === "'";
  const isJoiner = (ch) => '.:/\\-+*=^<>~|&−×÷±'.includes(ch);
  const isAsciiOpen = (ch) => ch === '(' || ch === '[' || ch === '{';
  const isAsciiClose = (ch) => ch === ')' || ch === ']' || ch === '}';
  const isSign = (ch) => ch === '+' || ch === '-' || ch === '−' || ch === '±';
  const isNoStart = (tok) => Boolean(tok && tok.kind === 'char' && __pWrapNoStart.includes(tok.text));
  const isNoEnd = (tok) => Boolean(tok && tok.kind === 'char' && __pWrapNoEnd.includes(tok.text));
  const trimSpaces = (toks) => {
    let sIdx = 0;
    let eIdx = toks.length;
    while (sIdx < eIdx && toks[sIdx].kind === 'space') sIdx++;
    while (eIdx > sIdx && toks[eIdx - 1].kind === 'space') eIdx--;
    return toks.slice(sIdx, eIdx);
  };
  const joinToks = (toks) => {
    let out = '';
    for (let i = 0; i < toks.length; i++) out += toks[i].text;
    return out;
  };
  const countNonSpace = (toks) => {
    let cnt = 0;
    for (let i = 0; i < toks.length; i++) if (toks[i].kind !== 'space') cnt++;
    return cnt;
  };
  const tokenize = (paragraph) => {
    const chars = Array.from(paragraph);
    const tokens = [];
    let i = 0;
    while (i < chars.length) {
      const ch = chars[i];
      if (/\s/.test(ch)) {
        while (i < chars.length && /\s/.test(chars[i])) i++;
        tokens.push({ kind: 'space', text: ' ' });
        continue;
      }
      const nextCh = chars[i + 1];
      if (isCore(ch) || (isSign(ch) && nextCh !== undefined && /[0-9]/.test(nextCh))) {
        let buf = ch;
        let parenDepth = 0;
        i++;
        while (i < chars.length) {
          const c = chars[i];
          if (isCore(c) || isSuffix(c)) {
            buf += c;
            i++;
            continue;
          }
          if (isAsciiOpen(c)) {
            const after = chars[i + 1];
            if (after !== undefined && (isCore(after) || isAsciiOpen(after) || isAsciiClose(after) || isSign(after))) {
              buf += c;
              parenDepth++;
              i++;
              continue;
            }
            break;
          }
          if (isAsciiClose(c)) {
            if (parenDepth > 0) {
              buf += c;
              parenDepth--;
              i++;
              continue;
            }
            break;
          }
          if (isJoiner(c) || (c === ',' && parenDepth > 0)) {
            const after = chars[i + 1];
            const after2 = chars[i + 2];
            if (
              after !== undefined &&
              (isCore(after) || isAsciiOpen(after) || (isSign(after) && after2 !== undefined && isCore(after2)))
            ) {
              buf += c;
              i++;
              continue;
            }
            break;
          }
          break;
        }
        tokens.push({ kind: 'atom', text: buf });
        continue;
      }
      tokens.push({ kind: 'char', text: ch });
      i++;
    }
    return tokens;
  };
  const hardSplit = (txt) => {
    const cs = Array.from(txt);
    const parts = [];
    let buf = '';
    for (let i = 0; i < cs.length; i++) {
      const ch = cs[i];
      if (buf && measureWidth(buf + ch) > limit + eps) {
        parts.push(buf);
        buf = ch;
      } else {
        buf += ch;
      }
    }
    if (buf) parts.push(buf);
    return parts;
  };
  const lines = [];
  const paragraphs = str.split(/\r?\n/);
  for (let pi = 0; pi < paragraphs.length; pi++) {
    const tokens = tokenize(paragraphs[pi]);
    let cur = [];
    let pendingSpace = false;
    const flush = (toks) => {
      const trimmed = trimSpaces(toks);
      if (trimmed.length > 0) lines.push(joinToks(trimmed));
    };
    for (let ti = 0; ti < tokens.length; ti++) {
      const tok = tokens[ti];
      if (tok.kind === 'space') {
        if (cur.length > 0) pendingSpace = true;
        continue;
      }
      if (cur.length === 0) {
        pendingSpace = false;
        if (measureWidth(tok.text) <= limit + eps) {
          cur = [tok];
        } else {
          const parts = hardSplit(tok.text);
          for (let p = 0; p < parts.length - 1; p++) lines.push(parts[p]);
          const last = parts[parts.length - 1];
          cur = last ? [{ kind: 'atom', text: last }] : [];
        }
        continue;
      }
      const candidate = pendingSpace ? cur.concat([{ kind: 'space', text: ' ' }, tok]) : cur.concat([tok]);
      if (measureWidth(joinToks(candidate)) <= limit + eps) {
        cur = candidate;
        pendingSpace = false;
        continue;
      }
      pendingSpace = false;
      const tokWidth = measureWidth(tok.text);
      if (tokWidth > limit + eps) {
        const candCur = trimSpaces(cur);
        const carry = [];
        while (countNonSpace(candCur) > 1 && isNoEnd(candCur[candCur.length - 1])) {
          carry.unshift(candCur.pop());
          while (candCur.length > 0 && candCur[candCur.length - 1].kind === 'space') candCur.pop();
        }
        flush(candCur);
        const parts = hardSplit(joinToks(carry) + tok.text);
        for (let p = 0; p < parts.length - 1; p++) lines.push(parts[p]);
        const last = parts[parts.length - 1];
        cur = last ? [{ kind: 'atom', text: last }] : [];
        continue;
      }
      const candCur = trimSpaces(cur);
      const carry = [];
      let pulledForNoStart = false;
      if (isNoStart(tok)) {
        while (countNonSpace(candCur) > 1) {
          const popped = candCur.pop();
          carry.unshift(popped);
          if (popped.kind !== 'space') {
            pulledForNoStart = true;
            if (!isNoStart(popped)) break;
          }
        }
        while (candCur.length > 0 && candCur[candCur.length - 1].kind === 'space') candCur.pop();
      }
      while (countNonSpace(candCur) > 1 && isNoEnd(candCur[candCur.length - 1])) {
        carry.unshift(candCur.pop());
        while (candCur.length > 0 && candCur[candCur.length - 1].kind === 'space') candCur.pop();
      }
      const nextLineTokens = trimSpaces(carry.concat([tok]));
      const nextLineFits = measureWidth(joinToks(nextLineTokens)) <= limit + eps;
      if (carry.length > 0 && countNonSpace(candCur) >= 1 && nextLineFits) {
        flush(candCur);
        cur = nextLineTokens;
      } else if (isNoStart(tok) && !pulledForNoStart && limit >= tokWidth * 2 - eps) {
        cur = trimSpaces(cur).concat([tok]);
        flush(cur);
        cur = [];
      } else if (isNoStart(tok) && pulledForNoStart && limit >= tokWidth * 2 - eps) {
        cur = trimSpaces(cur).concat([tok]);
        flush(cur);
        cur = [];
      } else {
        flush(cur);
        cur = [tok];
      }
    }
    flush(cur);
  }
  return lines;
}
function __pCreatePen(g, pal, layout) {
  const u = layout.unit;
  function fontStr(size, weight, family) {
    return (weight || 600) + ' ' + Math.max(10, Math.round(size)) + 'px ' + (family || pal.fontFamily);
  }
  function fitSize(str, maxWidth, maxSize, minSize, weight, family) {
    const s = String(str);
    let sz = Math.max(minSize || 12, maxSize);
    const floor = Math.max(10, minSize || 12);
    if (!maxWidth || maxWidth <= 0) return sz;
    g.font = fontStr(sz, weight, family);
    const measured = g.measureText(s).width;
    if (measured <= maxWidth || measured <= 0) return sz;
    sz = Math.max(floor, Math.floor((sz * maxWidth) / measured));
    return sz;
  }
  function text(str, x, y, opts) {
    const o = opts || {};
    const s = String(str);
    const weight = o.weight || 600;
    const family = o.family || pal.fontFamily;
    const size = o.maxWidth ? fitSize(s, o.maxWidth, o.size || 30 * u, o.minSize || 14 * u, weight, family) : o.size || 30 * u;
    g.font = fontStr(size, weight, family);
    g.fillStyle = o.color || pal.ink;
    g.textAlign = o.align || 'left';
    g.textBaseline = o.baseline || 'middle';
    if (o.maxWidth && o.maxWidth > 0) g.fillText(s, x, y, o.maxWidth);
    else g.fillText(s, x, y);
    return size;
  }
  function wrappedText(str, x, y, maxW, maxH, opts) {
    const o = opts || {};
    const s = String(str);
    const weight = o.weight || 500;
    const family = o.family || pal.fontFamily;
    let sz = o.size || 28 * u;
    const minSz = o.minSize || 24 * u;
    const maxLines = o.maxLines || 2;
    const splitLines = (fontSize) => {
      g.font = fontStr(fontSize, weight, family);
      return __pWrapTextLines(s, maxW, (txt) => g.measureText(txt).width);
    };
    let lines = splitLines(sz);
    while (lines.length > maxLines && sz > minSz) {
      sz = Math.max(minSz, sz - 2 * u);
      lines = splitLines(sz);
    }
    if (lines.length > maxLines) {
      lines = lines.slice(0, maxLines);
      const tailChars = Array.from(lines[maxLines - 1] || '');
      if (tailChars.length > 1) {
        tailChars.pop();
        while (tailChars.length > 1 && (__pWrapNoEnd.includes(tailChars[tailChars.length - 1]) || tailChars[tailChars.length - 1] === ' ')) {
          tailChars.pop();
        }
        lines[maxLines - 1] = tailChars.join('') + '…';
      }
    }
    const lineH = sz * 1.32;
    const totalH = lines.length * lineH;
    const startY = y - totalH / 2 + lineH / 2;
    g.font = fontStr(sz, weight, family);
    g.fillStyle = o.color || pal.muted;
    g.textAlign = o.align || 'center';
    g.textBaseline = 'middle';
    lines.forEach((ln, idx) => g.fillText(ln, x, startY + idx * lineH, maxW));
  }
  function box(x, y, w, h, opts) {
    const o = opts || {};
    const r = o.radius !== undefined ? o.radius : 14 * u;
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    if (o.fill) {
      g.fillStyle = o.fill;
      g.fill();
    }
    if (o.stroke) {
      g.lineWidth = o.lineWidth || 2.2 * u;
      g.strokeStyle = o.stroke;
      g.stroke();
    }
  }
  function highlightStroke(x, y, w, h, color, radius, lw) {
    const r = radius !== undefined ? radius : 14 * u;
    const baseLw = lw || 3 * u;
    g.save();
    g.beginPath();
    g.roundRect(x - 4 * u, y - 4 * u, w + 8 * u, h + 8 * u, r + 4 * u);
    g.strokeStyle = __pRgba(color, pal.dark ? 0.32 : 0.24);
    g.lineWidth = baseLw * 2;
    g.stroke();
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    g.strokeStyle = color;
    g.lineWidth = baseLw;
    g.stroke();
    g.restore();
  }
  function chip(label, x, y, w, h, opts) {
    const o = opts || {};
    box(x, y, w, h, {
      fill: o.fill || pal.panel,
      stroke: o.stroke || pal.edge,
      radius: o.radius !== undefined ? o.radius : 14 * u,
      lineWidth: o.lineWidth || 2.4 * u,
    });
    text(label, x + w / 2, y + h / 2, {
      size: o.fontSize || 34 * u,
      minSize: o.minSize || 16 * u,
      color: o.color || pal.ink,
      align: 'center',
      weight: o.weight || 700,
      maxWidth: w - (o.padX || 22 * u),
    });
  }
  function line(x1, y1, x2, y2, color, lw, dash) {
    g.save();
    if (dash) g.setLineDash(dash);
    g.beginPath();
    g.moveTo(x1, y1);
    g.lineTo(x2, y2);
    g.strokeStyle = color || pal.edge;
    g.lineWidth = lw || 3 * u;
    g.stroke();
    g.restore();
  }
  function dot(x, y, r, color) {
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fillStyle = color || pal.accent;
    g.fill();
  }
  function arrow(x1, y1, x2, y2, color, lw, headSize) {
    const c = color || pal.accent;
    const w = lw || 3.6 * u;
    const sz = headSize || 12 * u;
    line(x1, y1, x2, y2, c, w);
    const ang = Math.atan2(y2 - y1, x2 - x1);
    line(x2, y2, x2 - sz * Math.cos(ang - 0.52), y2 - sz * Math.sin(ang - 0.52), c, w);
    line(x2, y2, x2 - sz * Math.cos(ang + 0.52), y2 - sz * Math.sin(ang + 0.52), c, w);
  }
  function background() {
    if (__pSkipStageBackground) return;
    const grad = g.createLinearGradient(0, 0, layout.width, layout.height);
    grad.addColorStop(0, pal.bgTop);
    grad.addColorStop(0.65, pal.bg);
    grad.addColorStop(1, pal.bgBottom);
    g.fillStyle = grad;
    g.fillRect(0, 0, layout.width, layout.height);
    const glow = g.createRadialGradient(
      layout.width * 0.25,
      layout.height * 0.2,
      10 * u,
      layout.width * 0.25,
      layout.height * 0.2,
      Math.max(layout.width, layout.height) * 0.58,
    );
    glow.addColorStop(0, __pRgba(pal.accent, pal.dark ? 0.11 : 0.06));
    glow.addColorStop(1, __pRgba(pal.accent, 0));
    g.fillStyle = glow;
    g.fillRect(0, 0, layout.width, layout.height);
    const step = Math.round(56 * u);
    g.fillStyle = __pRgba(pal.ink, pal.dark ? 0.055 : 0.05);
    for (let x = step; x < layout.width; x += step) {
      for (let y = step; y < layout.height; y += step) {
        g.fillRect(x, y, 2 * u, 2 * u);
      }
    }
  }
  function head(title, statusLabel) {
    const h = layout.header;
    const cy = h.y + h.height / 2;
    const barH = Math.min(h.height * 0.64, 48 * u);
    box(h.x, cy - barH / 2, 8 * u, barH, { fill: pal.accent, radius: 4 * u });
    const statusW = statusLabel ? Math.min(h.width * 0.3, 256 * u) : 0;
    const titleMaxW = h.width - 28 * u - (statusW ? statusW + 20 * u : 0);
    text(title, h.x + 26 * u, cy, {
      size: (layout.portrait ? 46 : 48) * u,
      minSize: 28 * u,
      color: pal.ink,
      align: 'left',
      weight: 800,
      maxWidth: titleMaxW,
    });
    if (statusLabel) {
      const pillH = Math.min(h.height * 0.58, 48 * u);
      chip(statusLabel, h.x + h.width - statusW, cy - pillH / 2, statusW, pillH, {
        fill: pal.accentSoft,
        stroke: pal.accentBorder,
        color: pal.accent,
        fontSize: 24 * u,
        minSize: 24 * u,
        radius: pillH / 2,
        weight: 700,
      });
    }
  }
  return { fontStr, fitSize, text, wrappedText, box, highlightStroke, chip, line, dot, arrow, background, head };
}
