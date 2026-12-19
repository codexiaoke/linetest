// 所有印版由同一拍点驱动。固定纹理只依赖坐标，任意跳帧时纸纹不闪烁。
const pi = Math.PI;
const sin = Math.sin;
const cos = Math.cos;
const round = (x) => Math.round(x * 100) / 100;
function repeat(n, fn) {
  return Array.from({ length: n }, (_, i) => fn(i)).join('');
}
function circle([x, y], r, fill, [stroke = 'none', w = 0] = []) {
  return `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${w}"/>`;
}
function group(transform, art) {
  return `<g transform="${transform}">${art}</g>`;
}
function burst(n, outer, inner) {
  return (
    repeat(n * 2, (i) => {
      const r = i % 2 ? inner : outer * (1 + 0.22 * cos(i * 7));
      return (i ? 'L' : 'M') + round(r * cos((i * pi) / n)) + ' ' + round(r * sin((i * pi) / n));
    }) + 'Z'
  );
}
function flare([x, y], size, angle, [fg, bg]) {
  return group(
    `translate(${x} ${y}) rotate(${angle}) scale(${size})`,
    `<path d="M0 -1L.07 -.23 .46 -.47 .2 -.07 .85 0 .18 .08 .42 .5 .06 .22 0 1 -.07 .24 -.4 .44 -.19 .07 -.86 0 -.17 -.07 -.42 -.43 -.07 -.2Z" fill="${fg}" stroke="${bg}" stroke-width=".055"/>`,
  );
}

function rhythm(ctx) {
  const length = dur(ctx),
    bpm = Math.max(40, Math.min(240, Number(ctx.props.bpm) || 116));
  const total = (length * bpm) / 60;
  // 至少留一拍完整海报。很短的片段优先保留可读画面。
  const end = Math.max(0, Math.floor(total - 1));
  const b = Math.min(end, Math.max(0, (ctx.timeSec * bpm) / 60));
  const pulse = end ? Math.exp(-5.6 * (b % 1)) * Math.min(1, end - b) : 0;
  const turn = (x) => ctx.motion.smoothstep(x - 0.65, x, b);
  const swap =
    end < 3 ? 0 : turn(Math.max(1, Math.round(end * 0.22))) - turn(Math.round(end * 0.63));
  return { b, pulse, swap, flip: sin(pi * swap) };
}

function dots(id, color) {
  const ink = repeat(34, (i) => circle([9, i * 18 + 9], round(8.9 * (1 - i / 34)), color));
  return `<pattern id="${id}" width="18" height="3400" patternUnits="userSpaceOnUse">${ink}</pattern>`;
}
function field(id, x, y, tilt) {
  return group(
    `translate(${x} ${y}) rotate(${tilt})`,
    `<rect x="-2400" width="4800" height="660" fill="url(#${id})"/>`,
  );
}
function printBackdrop(g, slot, color, beat) {
  const { w, h, tall } = g;
  const { ink, hot, paper } = color;
  const { b, swap, pulse } = beat;
  const [x, y, d] = slot;
  const cx = x + d / 2,
    cy = y + d / 2,
    drift = round(18 * sin(b * 1.23));
  const alt = swap > 0.5 ? hot : paper;
  const ray = burst(23, d * 0.93, d * 0.4);
  const transform = `translate(${cx} ${cy}) rotate(${round(-12 + 5 * sin(b * 1.4) + 20 * swap)}) scale(${1 + 0.065 * pulse})`;
  const mark = `<path d="${ray}" fill="${ink}" transform="translate(8 13)"/><path d="${ray}" fill="${alt}"/>`;
  const edge = round((h * swap) / 2);
  const ground =
    `<rect width="${w}" height="${h}" fill="${hot}"/>` +
    field('fade', 0, -52 + drift, -23) +
    field('fade', w, h + 72 - drift, 157);
  const sheet = `<path d="M0 0H${w}V${edge}H0ZM0 ${h}H${w}V${h - edge}H0Z" fill="${paper}"/>`;
  const angle = tall ? -24 : -14;
  const band =
    field('fade', 0, cy + 175 + drift, angle) + field('fade', w, h + 100 - drift, 180 + angle);
  const levels = tall
    ? repeat(Math.ceil(w / 22), (i) => {
        const amp = round(
          32 +
            152 * (0.5 + 0.5 * cos(i * 0.36 + b * 1.2)) * (0.5 + 0.5 * sin(i * 11.46 + b * 3.7)) +
            pulse * 38,
        );
        return `M${i * 22} 5v-${amp}h14v${amp}Z`;
      })
    : '';
  const ribbon = group(
    `translate(0 ${h - (tall ? 120 : 35)}) rotate(${tall ? -6 : -3})`,
    `<path d="${levels}" fill="${ink}"/><rect width="2600" height="460" fill="${alt}"/>` +
      field('fade', 0, 0, 0),
  );
  const speck = repeat(95, (i) => `M${(i * 107) % 181} ${(i * i * 17) % 197}l2 -1 1 2Z`);
  const grain = `<pattern width="181" height="197" id="fleck" patternUnits="userSpaceOnUse"><path d="${speck}" fill="${ink}" opacity=".32"/></pattern>`;
  return `<svg width="${w}" height="${h}" style="position:absolute;inset:0"><defs>${dots('fade', ink)}${dots('tint', hot)}${grain}</defs>${ground}${sheet}${swap === 1 ? field('tint', 0, 0, -23) : ''}${group(transform, mark)}${band}${ribbon}<rect width="${w}" height="${h}" fill="url(#fleck)"/></svg>`;
}

// 黑胶沟槽和反光分开运动，标签与唱片同转。
function record(c, beat) {
  const { ink, paper, hot } = c;
  const groove = repeat(64, (i) =>
    circle([0, 0], 132 + i * 2.38, 'none', [i % 9 ? '#ffffff24' : ink, i % 9 ? 0.7 : 3]),
  );
  const angle = round(beat.b * 108 + beat.swap * 80);
  const eye =
    `<path d="M-64 0Q-4 -49 64 0Q0 54 -64 0" fill="${paper}"/>` +
    circle([0, 0], 23, ink) +
    circle([-7, -6], 7, paper);
  const label =
    circle([0, 0], 106, hot, [paper, 2]) + `<path d="${burst(15, 76, 39)}" fill="${ink}"/>` + eye;
  const shine = `<path d="M0 0L-86 -274A287 287 0 0 1 88 -273ZM0 0L75 274A284 284 0 0 1 -70 275Z" fill="url(#shine)"/>`;
  return (
    circle([0, 0], 293, ink, [paper, 5]) +
    group('rotate(' + round(22 * sin(beat.b) - 61) + ')', shine) +
    groove +
    circle([0, 0], 122, ink) +
    group('rotate(' + angle + ')', label)
  );
}

function saxophone(c, beat) {
  const { ink, paper, hot } = c;
  const body = `M-221 -202Q-110 -296 -97 -172L-98 135C-95 282 98 279 108 138L126 13`;
  const tube = (width, stroke) =>
    `<path d="${body}" fill="none" stroke-linejoin="round" stroke="${stroke}" stroke-width="${width}"/>`;
  const neck = `<path d="M-249 -183L-199 -235 -173 -207 -238 -169Z" fill="${ink}"/>`;
  const keys = repeat(7, (i) => {
    const x = -96 + round(sin(i * 1.8) * 12),
      y = i * 43 - 120;
    return (
      circle([x, y], 18, ink) +
      circle([x - 4, y - 4], 12, cos(beat.b * pi + i) > 0.4 ? hot : paper, [ink, 4])
    );
  });
  const brass = `<path d="M-36 -134Q64 -71 43 125L167 150Q145 -46 272 -163Z" fill="${paper}" stroke="${ink}" stroke-width="18"/>
    <path d="M16 -85Q110 -32 82 123L128 132Q122 -21 219 -113" fill="${hot}"/>
    <ellipse cx="114" cy="-141" rx="164" ry="83" fill="${ink}" stroke="${paper}" stroke-width="11"/>
    <ellipse cx="108" cy="-121" rx="110" ry="45" fill="${hot}"/>
    <ellipse cx="111" cy="-109" rx="77" ry="33" fill="${ink}"/>`;
  return group(
    'rotate(12)',
    tube(128, ink) + tube(93, hot) + tube(57, paper) + tube(21, ink) + neck + brass + keys,
  );
}
function synth(c, beat) {
  const { ink, paper, hot } = c;
  const keys = repeat(
    14,
    (i) =>
      `<rect x="${i * 36 - 252}" y="-18" width="33" height="154" rx="5" fill="${Math.floor(beat.b * 2) % 14 === i ? hot : paper}"/>`,
  );
  const black = repeat(13, (i) =>
    [2, 6].includes(i % 7)
      ? ''
      : `<rect x="${i * 36 - 228}" y="-21" width="22" height="94" fill="${ink}"/>`,
  );
  const pads = repeat(9, (i) =>
    circle([36 + i * 26, -120], 9, (beat.b * 3 + i) % 5 < 1 ? paper : hot),
  );
  const knobs = repeat(
    6,
    (i) => circle([50 + i * 36, -70], 15, paper) + circle([50 + i * 36, -70], 10, ink),
  );
  const wave = repeat(
    110,
    (i) =>
      (i ? 'L' : 'M') +
      (i * 2 - 240) +
      ' ' +
      round(-98 + 32 * sin(i * 0.18 + beat.b) * cos(i * 0.04 + beat.b)),
  );
  return group(
    'rotate(-16)',
    `<rect x="-278" y="-167" width="556" height="350" rx="22" fill="${hot}" stroke="${ink}" stroke-width="11"/><rect x="-278" y="-190" width="556" height="350" rx="22" fill="${ink}" stroke="${paper}" stroke-width="8"/><rect x="-252" y="-150" width="244" height="106" rx="6" fill="${hot}"/><path d="${wave}" stroke="${ink}" stroke-width="9" fill="none"/>` +
      keys +
      black +
      pads +
      knobs,
  );
}
function book(c, beat) {
  const { paper, ink, hot } = c;
  const side = `<path d="M0 -121Q123 -202 273 -161V202Q113 151 0 222Z" fill="${hot}" stroke="${ink}" stroke-width="17"/>
    <path d="M0 -128Q113 -218 246 -188V164Q118 116 0 208Z" fill="${paper}" stroke="${ink}" stroke-width="11"/>`;
  const lines = repeat(
    8,
    (i) =>
      `<path d="M32 ${-67 + i * 30}q65 -44 ${i % 3 ? 174 : 119} -34" fill="none" stroke="${i === 0 ? hot : ink}" stroke-width="${i === 0 ? 19 : 7}"/>`,
  );
  const turn = cos(beat.b * pi * 0.5);
  const page = `<path d="M0 -128Q70 -230 221 -245V66Q100 92 0 208Z" fill="${paper}" stroke="${ink}" stroke-width="10"/>`;
  return group(
    'rotate(-10)',
    side + lines + group('scale(-1 1)', side + lines) + group('scale(' + round(turn) + ' 1)', page),
  );
}
function subject(kind, c, beat) {
  const { b, flip, pulse } = beat;
  const draw = { vinyl: record, sax: saxophone, synth, book }[kind];
  const scale = round(0.94 + 0.04 * pulse - 0.1 * flip);
  const motion = `rotate(${round(6 * sin(b * 1.5) - 8 * flip)}) scale(${scale})`;
  const stars =
    flare([239, -184], 89 + 22 * pulse, 16, [c.paper, c.ink]) +
    flare([-243, 195], 84 + 12 * pulse, -9, [c.hot, c.ink]) +
    flare([174, -258], 27, 5, [c.paper, c.ink]);
  return `<svg width="100%" height="100%" viewBox="-320 -320 640 640" style="overflow:visible"><defs><linearGradient id="shine"><stop stop-color="${c.ink}"/><stop offset=".5" stop-color="${c.paper}" stop-opacity=".82"/><stop offset="1" stop-color="${c.ink}"/></linearGradient></defs>${group(motion, draw(c, beat))}${stars}</svg>`;
}

// 整行排版保留字体字距。逐字倾斜会让相邻字符的矩形包围盒互相覆盖，误报遮挡。
function lettering(value, rect, { color, beat }, primary) {
  const { b, pulse, swap, flip } = beat;
  const { ink, paper } = color;
  const label = String(value).replace(/\s+/g, ' ').trim();
  const ideal = fit(label.replace(/[MW]/g, '宽'), rect[2] * 0.93, rect[3] * 1.72);
  const size = Math.min(ideal, rect[3] * 0.96);
  const stretch = Math.min(1.6, ideal / size);
  const height = Math.min(1.52, (rect[3] * 1.04) / size);
  const dark = primary || swap > 0.5;
  const fg = dark ? ink : paper,
    shadow = dark ? paper : ink;
  const tilt = round(-4 + 8 * swap + sin(b * 2));
  const squash = round(1 - 0.76 * flip);
  const jump = round((primary ? -0.045 : 0.045) * pulse);
  const outline = Array.from(
    { length: 10 },
    (_, i) =>
      round(0.045 * cos((i * pi) / 5)) + 'em ' + round(0.045 * sin((i * pi) / 5)) + 'em ' + shadow,
  ).join(',');
  const css = `flex:none;white-space:pre;text-align:center;line-height:1.5;font-size:${size}px;font-weight:1000;letter-spacing:.005em;transform:translateY(${jump}em) skew(-7deg,${tilt}deg) scale(${stretch},${squash * height});color:${fg};-webkit-text-stroke:.027em ${fg};text-shadow:${outline},-.047em .058em ${ink},-.064em .085em ${ink}`;
  return tile(primary ? 'title' : 'kicker', rect, '', `<div style="${css}">${esc(label)}</div>`);
}
function layout(ctx, g) {
  const { title, kicker, subject: kind } = ctx.props;
  const c = { ink: ctx.theme.foreground, paper: ctx.theme.background, hot: ctx.theme.accent };
  const beat = rhythm(ctx);
  const slot = g.tall
    ? kicker || kind === 'custom'
      ? [172, 434, 672, 672]
      : [84, 480, 848, 848]
    : [1030, 92, 752, 752];
  const top = g.tall ? [76, 136, 864, 284] : [120, kicker ? 160 : 270, 874, 312];
  const lower = g.tall ? [76, 1110, 864, 240] : [120, 491, 874, 270];
  const items = [];
  if (kind !== 'custom') items.push(tile('subject', slot, '', subject(kind, c, beat)));
  const swap = kicker && beat.swap > 0.5;
  items.push(lettering(title, swap ? lower : top, { color: c, beat }, true));
  if (kicker) items.push(lettering(kicker, swap ? top : lower, { color: c, beat }, false));
  return { items, backdrop: printBackdrop(g, slot, c, beat) };
}
