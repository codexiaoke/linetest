// 设计坐标只在最外层换算一次，两个入口使用相同的可见前景几何。
// 横屏内容下沿 844，竖屏 1350，避开最宽双行字幕和右侧平台控件。
function grid(ctx) {
  const tall = ctx.height > ctx.width;
  return tall
    ? { tall, w: 1080, h: 1920, x: 80, y: 140, span: 860, bottom: 1350 }
    : { tall, w: 1920, h: 1080, x: 120, y: 84, span: 1680, bottom: 844 };
}

function esc(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function fit(value, width, cap) {
  const em = Array.from(String(value)).reduce(
    (n, c) => n + (/[0-9]/.test(c) ? 0.72 : /[a-ln-vx-z .,:|]/.test(c) ? 0.68 : 1.04),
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
  const line = `linear-gradient(var(--hot),var(--hot)) left 96%/${100 * progress}% .066em no-repeat`;
  return (
    esc(str.slice(0, pos)) +
    `<span style="color:var(--emphasis,var(--ink));background:${line}">${esc(word)}</span>` +
    esc(str.slice(pos + String(word).length))
  );
}

function tile(id, rect, style, body) {
  const [x, y, width, height] = rect;
  return { id, x, y, width, height, style, body, scale: 1 };
}

// 弹性入场围绕中心缩放，实测框随过冲而变化。不可见帧直接省掉节点。
function pop(ctx, item, start, lift = 32) {
  const t = ctx.motion.segment(ctx.progress, start, start + 0.16);
  if (t === 0) return null;
  const p = ctx.motion.springPop(t * 0.53, 0, { stiffness: 390, damping: 24 });
  const scale = 0.84 + 0.16 * p;
  return {
    ...item,
    scale,
    x: item.x + (item.width * (1 - scale)) / 2,
    y: item.y + (item.height * (1 - scale)) / 2 + lift * (1 - p),
    style: item.style + `;opacity:${Math.min(1, t * 3)}`,
  };
}

function palette(ctx) {
  const { background, foreground, accent, fontFamily, surfacePattern, subtitleHighlightColor } =
    ctx.theme;
  const mix = (weight) => ctx.motion.mixHex(background, foreground, weight);
  const hair = mix(0.09);
  const patterns = {
    dots: `radial-gradient(${hair} 1.5px,transparent 2px) 0 0/30px 30px`,
    paper: `repeating-linear-gradient(108deg,transparent 0 4px,${mix(0.025)} 4px 5px)`,
    grid: `linear-gradient(${hair} 1px,transparent 1px) 0 0/56px 56px,linear-gradient(90deg,${hair} 1px,transparent 1px) 0 0/56px 56px`,
  };
  const pattern = patterns[surfacePattern === 'blueprint' ? 'grid' : surfacePattern] || 'none';
  const font = fontFamily.replace(/[^\p{L}\p{N} _,-]/gu, '') || 'sans-serif';
  return `*{box-sizing:border-box}
    main{position:absolute;left:0;top:0;transform-origin:0 0;white-space:nowrap;line-height:1.46;
      --base:${background};--ink:${foreground};--key:${accent};--hot:${subtitleHighlightColor || accent};
      --soft:${mix(0.69)};--line:${mix(0.18)};--wash:${mix(0.055)};--stock:${pattern},${background};
      color:var(--ink);font-family:${font},sans-serif;font-variant-numeric:tabular-nums}
    section{position:absolute;transform-origin:0 0;display:flex;flex-direction:column;justify-content:center}
    .row{display:flex;align-items:center;justify-content:space-between}
    .mono{font-family:monospace;font-variant-numeric:tabular-nums}
    .pill{display:inline-flex;align-items:center;justify-content:center;align-self:flex-start;border-radius:1000px;background:var(--ink);color:var(--base);font-weight:700;padding:.36em .82em}`;
}

function boxes(items, sx, sy) {
  return items.map(({ id, x, y, width, height, scale }) => ({
    id,
    box: { x: x * sx, y: y * sy, width: width * scale * sx, height: height * scale * sy },
  }));
}

/** 仅计可见内容，不把实底或透明取景框中心算作前景。 */
export function measureElements(ctx) {
  const g = grid(ctx);
  return boxes(layout(ctx, g).filter(Boolean), ctx.width / g.w, ctx.height / g.h);
}

/** 只依赖当前帧和作品主题。独立源码无跨帧状态，拖动和乱序导出一致。 */
export function renderFrame(ctx) {
  const g = grid(ctx);
  const sx = ctx.width / g.w,
    sy = ctx.height / g.h;
  const items = layout(ctx, g).filter(Boolean);
  const body = items
    .map(
      (t) =>
        `<section data-lt-id="${t.id}" style="left:${t.x}px;top:${t.y}px;width:${t.width}px;height:${t.height}px;transform:scale(${t.scale});${t.style}">${t.body}</section>`,
    )
    .join('');
  const html = `<main style="width:${g.w}px;height:${g.h}px;transform:scale(${sx},${sy});background:${opaqueBackdrop ? 'var(--stock)' : 'transparent'}">${body}</main>`;
  return { html, css: palette(ctx), opaqueBackdrop, elements: boxes(items, sx, sy) };
}
