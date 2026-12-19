// 设计坐标在最外层统一换算，前景几何与实测盒保持一致。
// 横屏安全底边 844，竖屏 1350（且水平避开平台右侧控件区），为双行字幕预留净空。
function grid(ctx) {
  const tall = ctx.height > ctx.width;
  return tall
    ? { tall, w: 1080, h: 1920, x: 76, y: 136, span: 864, bottom: 1350 }
    : { tall, w: 1920, h: 1080, x: 120, y: 84, span: 1680, bottom: 844 };
}

function esc(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function dur(ctx) {
  const raw =
    ctx.durationSec ||
    (ctx.totalFrames && ctx.fps ? (ctx.totalFrames * ctx.fps.denominator) / ctx.fps.numerator : 4);
  return Math.max(0.5, raw);
}

// 按物理秒数推进节奏，极短片段按比例压缩，避免长片段入场拖沓或短片段未展开。
function enter(ctx, delaySec, spanSec = 0.34) {
  const total = dur(ctx);
  const scale = Math.min(1, (total * 0.68) / Math.max(0.36, Math.max(0, delaySec) + spanSec));
  const start = delaySec * scale;
  const span = Math.max(0.12, spanSec * scale);
  return ctx.motion.smoothstep(start, start + span, ctx.timeSec);
}

// 温和退场收束但不降到零不透明度，保证末帧保留有效测量框且与片段叠化衔接自然。
function exitFade(ctx, fadeSec = 0.28) {
  const total = dur(ctx);
  if (total <= 0.9) return 1;
  const start = Math.max(0.45, total - fadeSec);
  if (ctx.timeSec <= start) return 1;
  return 1 - 0.72 * ctx.motion.smoothstep(start, total, ctx.timeSec);
}

function isDarkHex(hex) {
  const s = String(hex || '#101215').replace('#', '');
  const r = parseInt(s.slice(0, 2), 16) || 0;
  const g = parseInt(s.slice(2, 4), 16) || 0;
  const b = parseInt(s.slice(4, 6), 16) || 0;
  return 0.299 * r + 0.587 * g + 0.114 * b < 140;
}

function hexAlpha(hex, alpha) {
  const s = String(hex || '#101215').replace('#', '');
  const r = parseInt(s.slice(0, 2), 16) || 0;
  const g = parseInt(s.slice(2, 4), 16) || 0;
  const b = parseInt(s.slice(4, 6), 16) || 0;
  return `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
}

function fit(value, width, cap) {
  const em = Array.from(String(value)).reduce(
    (n, c) =>
      n + (/[0-9]/.test(c) ? 0.68 : /[a-ln-vx-z .,:|/+-]/.test(c) ? 0.64 : /[A-Z]/.test(c) ? 0.8 : 1.05),
    0,
  );
  return Math.min(cap, width / Math.max(1, em));
}

function text(value, width, cap, style = '') {
  return `<div style="font-size:${fit(value, width, cap)}px;${style}">${esc(value)}</div>`;
}

function accent(value, word, progress) {
  const str = String(value);
  const pos = word ? str.indexOf(word) : -1;
  if (pos < 0) return esc(str);
  const line = `linear-gradient(var(--hot),var(--hot)) left 96%/${100 * progress}% .08em no-repeat`;
  return (
    esc(str.slice(0, pos)) +
    `<span style="color:var(--emphasis,var(--ink));background:${line}">${esc(word)}</span>` +
    esc(str.slice(pos + String(word).length))
  );
}

// 解析带货币符号、正负号、千分位逗号与后缀单位的指标数值，用于逐帧滚数与比例尺。
function parseMetricValue(raw) {
  const match = String(raw || '')
    .trim()
    .match(/^([¥$€£+-]?)\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s*(.*)$/);
  if (!match) return null;
  const numStr = match[2].replaceAll(',', '');
  const value = Number(numStr);
  if (!Number.isFinite(value)) return null;
  const dot = numStr.indexOf('.');
  return {
    prefix: match[1] || '',
    value,
    decimals: dot >= 0 ? numStr.length - dot - 1 : 0,
    commas: match[2].includes(','),
    unit: (match[3] || '').trim(),
  };
}

function formatCountUp(raw, p) {
  const parsed = parseMetricValue(raw);
  if (!parsed || p >= 0.999) return String(raw);
  const cur = parsed.value * p;
  let num = parsed.decimals > 0 ? cur.toFixed(parsed.decimals) : String(Math.round(cur));
  if (parsed.commas) {
    const [intPart, decPart] = num.split('.');
    num = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (decPart ? '.' + decPart : '');
  }
  return `${parsed.prefix}${num}${parsed.unit ? ' ' + parsed.unit : ''}`;
}

function tile(id, rect, style, body) {
  const [x, y, width, height] = rect;
  return { id, x, y, width, height, style, body, scale: 1 };
}

// 弹性入场围绕中心缩放并附带温和退场；高阻尼避免竖屏贴边过冲。
function pop(ctx, item, delaySec, lift = 24) {
  const total = dur(ctx);
  const span = Math.min(0.42, total * 0.28);
  const t = ctx.motion.segment(ctx.timeSec, delaySec, delaySec + span);
  if (t <= 0) return null;
  const p = ctx.motion.springPop(t * 0.52, 0, { stiffness: 380, damping: 29 });
  const scale = 0.88 + 0.12 * p;
  const op = Math.max(0.08, Math.min(1, t * 2.8) * exitFade(ctx));
  return {
    ...item,
    scale,
    x: item.x + (item.width * (1 - scale)) / 2,
    y: item.y + (item.height * (1 - scale)) / 2 + lift * (1 - p),
    style: item.style + `;opacity:${op.toFixed(3)}`,
  };
}

function palette(ctx) {
  const {
    background,
    surface: rawSurface,
    foreground,
    accent: accentHex,
    fontFamily,
    surfacePattern,
    subtitleHighlightColor,
  } = ctx.theme;
  const dark = isDarkHex(background);
  const mix = (weight) => ctx.motion.mixHex(background, foreground, weight);
  const surface = rawSurface || mix(dark ? 0.085 : 0.045);
  const hair = mix(dark ? 0.1 : 0.085);
  const patterns = {
    dots: `radial-gradient(${hair} 1.5px,transparent 2px) 0 0/30px 30px`,
    paper: `repeating-linear-gradient(108deg,transparent 0 4px,${mix(0.025)} 4px 5px)`,
    grid: `linear-gradient(${hair} 1px,transparent 1px) 0 0/56px 56px,linear-gradient(90deg,${hair} 1px,transparent 1px) 0 0/56px 56px`,
  };
  const pattern = patterns[surfacePattern === 'blueprint' ? 'grid' : surfacePattern] || 'none';
  const glowTint = surfacePattern === 'paper' ? '#dba55c' : accentHex;
  const glowAlpha = (dark ? 0.13 : 0.08) * (surfacePattern === 'clean' ? 0.35 : 1);
  const glow = `radial-gradient(ellipse 88% 66% at 50% 0%,${hexAlpha(glowTint, glowAlpha)} 0%,transparent 72%)`;
  const stock = pattern === 'none' ? `${glow},${background}` : `${glow},${pattern},${background}`;
  const glass = hexAlpha(surface, dark ? 0.86 : 0.91);
  const border = hexAlpha(foreground, dark ? 0.16 : 0.13);
  const keySoft = hexAlpha(accentHex, dark ? 0.18 : 0.12);
  const keyRing = hexAlpha(accentHex, dark ? 0.42 : 0.28);
  const shadow = dark
    ? '0 22px 46px rgba(0,0,0,0.44),0 2px 10px rgba(0,0,0,0.28)'
    : '0 18px 42px rgba(15,23,42,0.10),0 2px 8px rgba(15,23,42,0.05)';
  const font = fontFamily.replace(/[^\p{L}\p{N} _,-]/gu, '') || 'sans-serif';
  return `*{box-sizing:border-box}
    main{position:absolute;left:0;top:0;transform-origin:0 0;white-space:nowrap;line-height:1.45;
      --base:${background};--surface:${surface};--glass:${glass};--ink:${foreground};
      --key:${accentHex};--hot:${subtitleHighlightColor || accentHex};--key-soft:${keySoft};--key-ring:${keyRing};
      --soft:${mix(0.68)};--line:${mix(0.17)};--border:${border};--wash:${mix(0.055)};
      --shadow:${shadow};--stock:${stock};--danger:#ef4444;--danger-soft:rgba(239,68,68,0.16);
      color:var(--ink);font-family:${font},"PingFang SC","Noto Sans CJK SC","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
    section{position:absolute;transform-origin:0 0;display:flex;flex-direction:column;justify-content:center}
    .row{display:flex;align-items:center;justify-content:space-between}
    .hstack{display:flex;align-items:center;gap:18px}
    .mono{font-family:"SF Mono","JetBrains Mono",Menlo,monospace;font-variant-numeric:tabular-nums}
    .pill{display:inline-flex;align-items:center;justify-content:center;align-self:flex-start;border-radius:999px;background:var(--key);color:var(--base);font-weight:800;padding:.3em .82em;letter-spacing:.02em}
    .pill-ink{display:inline-flex;align-items:center;justify-content:center;align-self:flex-start;border-radius:999px;background:var(--ink);color:var(--base);font-weight:750;padding:.3em .82em}
    .card{background:var(--surface);border:1.5px solid var(--border);box-shadow:var(--shadow)}
    .glass{background:var(--glass);border:1.5px solid var(--border);box-shadow:var(--shadow)}`;
}

function boxes(items, sx, sy) {
  return items.map(({ id, x, y, width, height, scale }) => ({
    id,
    box: { x: x * sx, y: y * sy, width: width * scale * sx, height: height * scale * sy },
  }));
}

function unpackLayout(raw) {
  if (Array.isArray(raw)) return { items: raw.filter(Boolean) };
  return {
    items: (raw.items || []).filter(Boolean),
    backdrop: raw.backdrop,
    camera: raw.camera,
    highlights: raw.highlights,
    pointerStyle: raw.pointerStyle,
  };
}

/** 仅计可见内容，不把实底或透明取景框中心算作前景。 */
export function measureElements(ctx) {
  const g = grid(ctx);
  const { items } = unpackLayout(layout(ctx, g));
  return boxes(items, ctx.width / g.w, ctx.height / g.h);
}

/** 只依赖当前帧和作品主题。独立源码无跨帧状态，拖动和乱序导出一致。 */
export function renderFrame(ctx) {
  const g = grid(ctx);
  const sx = ctx.width / g.w;
  const sy = ctx.height / g.h;
  const { items, backdrop = '', camera, highlights, pointerStyle } = unpackLayout(layout(ctx, g));
  const body = items
    .map(
      (t) =>
        `<section data-lt-id="${t.id}" style="left:${t.x}px;top:${t.y}px;width:${t.width}px;height:${t.height}px;transform:scale(${t.scale});${t.style}">${t.body}</section>`,
    )
    .join('');
  const html = `<main style="width:${g.w}px;height:${g.h}px;transform:scale(${sx},${sy});background:${opaqueBackdrop ? 'var(--stock)' : 'transparent'}">${backdrop}${body}</main>`;
  return {
    html,
    css: palette(ctx),
    opaqueBackdrop,
    elements: boxes(items, sx, sy),
    ...(camera ? { camera } : {}),
    ...(highlights ? { highlights } : {}),
    ...(pointerStyle ? { pointerStyle } : {}),
  };
}
