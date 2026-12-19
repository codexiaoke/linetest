// 在安全框内分别上报标题、图解，数据只通过转义后的文本节点进入 SVG。
function glyph(value, [x, y, width, size], color, { anchor = 'middle', mono = false } = {}) {
  const valueSize = fit(String(value).replace(/[MWmw@]/g, '宽'), width * 0.95, size);
  const family = mono ? 'font-family="Menlo,Consolas,monospace"' : '';
  return `<text x="${x}" y="${y}" dominant-baseline="central" text-anchor="${anchor}" font-weight="700" font-size="${round(valueSize)}" fill="${color}" ${family}>${esc(value)}</text>`;
}

function fadeIn(alpha, artwork) {
  return `<g opacity="${alpha}">${artwork}</g>`;
}

function shape([x, y, w, h], r, fill, { line = 'none', size = 2 } = {}) {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${line}" stroke-width="${size}"/>`;
}

function at(x, y, art) {
  return group(`translate(${round(x)} ${round(y)})`, art);
}

function sweep(d, weight, color, amount) {
  return path(
    d,
    'none',
    `stroke="${color}" stroke-width="${weight}" stroke-linecap="round" pathLength="1" stroke-dasharray="1 1" stroke-dashoffset="${1 - amount}"`,
  );
}

// 横屏左右分栏，竖屏上下排布。图解两版共用 840×680 的坐标，给双行字幕留足空间。
function lesson(ctx, g, picture, { background, emblem }) {
  const { fg, bg, key, open } = phase(ctx);
  const { title, kicker } = ctx.props;
  const x = g.tall ? 90 : 125,
    y = g.tall ? 163 : 283;
  const w = g.tall ? 842 : 738;
  const size = fit(String(title).replace(/[MWmw]/g, '宽'), w * 0.965, 128);
  const sub = kicker ? text(kicker, w * 0.94, 42, 'font-weight:500;opacity:.8') : '';
  const heading = tile(
    'title',
    [x, y + 20 * (1 - open), w, 324],
    `gap:12px;opacity:${0.55 + 0.45 * open}`,
    `<svg width="${w}" height="54">${emblem}</svg><div style="font-size:${size}px;font-weight:900;line-height:1.26">${esc(title)}</div>` +
      sub,
  );
  const graphic = tile(
    'diagram',
    g.tall ? [88, 594, 840, 680] : [942, 134, 840, 680],
    '',
    `<svg width="840" height="680">${picture}</svg>`,
  );
  const marks = repeat(43, (i) => block(i * 29, 0, 2, i % 7 ? 10 : 24, fg));
  const bottom = group(`translate(${x} ${g.h - 95})`, marks);
  return {
    items: [heading, graphic],
    backdrop: `<svg width="${g.w}" height="${g.h}" style="position:absolute;inset:0">${block(0, 0, g.w, g.h, bg) + background + fadeIn(0.28, bottom) + block(g.w - 155, g.h - 95, 70, 14, key)}</svg>`,
  };
}
