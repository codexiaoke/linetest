function sliceFruit(flesh, skin) {
  const wedges = repeat(10, (i) =>
    group(
      `rotate(${36 * i})`,
      path('M-4 -19L-36 -122Q0 -134 36 -122L4 -19Q0 -12 -4 -19', flesh) +
        stroke('M-17 -110l10 32M6 -57l9 -43M3 -115v24', '#fff6ae', 4, 0.6),
    ),
  );
  return dot(0, 0, 153, skin) + dot(0, 0, 140, '#fff6ce') + wedges;
}
function layout(ctx, g) {
  const { key, bg, mid, fg, t, open, variant } = phase(ctx);
  const skin = variant === 'lime' ? '#559530' : key;
  const flesh = variant === 'lime' ? '#cce638' : variant === 'grapefruit' ? '#ff706e' : '#ffad0a';
  const ground = `<defs>${ramp('tin', ['#71695c', '#ffffff', '#bcbcbc', '#ffffff', '#958e84'])}
 ${ramp('foil', [skin, flesh, bg, flesh, skin])}${ramp('wash', [bg, mid], 'x2="0" y2="1"')}</defs>
 <rect width="${g.w}" height="${g.h}" fill="url(#wash)"/>`;
  const bubbles = repeat(
    34,
    (i) =>
      `<circle cx="${(i * 193) % g.w}" cy="${round(((i * 347 + g.h * 2 - 185 * t) % (g.h + 120)) - 60)}" r="${8 + 3 * (i % 9)}" fill="none" stroke="#fffadd" stroke-width="4" opacity=".66"/>`,
  );
  const fruit = sliceFruit(flesh, skin);
  const leaf =
    path('M0 0Q-112 -163 -285 -103Q-203 63 0 0', fg) +
    stroke('M-4 -6Q-148 -93 -262 -94', bg, 4, 0.7);
  const shell =
    path('M-154 -350L-186 -292V304L-160 352H160L186 304V-292L154 -350Z', 'url(#foil)') +
    path('M-187 -121Q-107 -300 186 -179V43Q-100 -12 -186 195Z', skin) +
    path('M-186 93Q-26 -96 186 -20V149Q-73 87 -186 230Z', fg) +
    path('M-160 -352h320v20h-320ZM-160 336h320v20h-320Z', 'url(#tin)') +
    `<ellipse cy="-351" rx="159" ry="17" fill="url(#tin)"/><ellipse cy="-352" rx="140" ry="11" fill="#928c82"/>` +
    stroke('M-128 -300v574', '#ffffff', 22, 0.32) +
    stroke('M163 -284v555', fg, 12, 0.18) +
    group('translate(0 -19) scale(.79)', fruit) +
    group('translate(27 -132) rotate(44) scale(.4)', leaf) +
    repeat(38, (i) => dot(((i * 89) % 327) - 161, ((i * 179) % 574) - 282, (i % 5) + 2, '#fffbd9'));
  const can = group(
    `translate(0 ${round(15 * sin(t) + 280 * (1 - open))}) rotate(${round(24 - 39 * open + 4 * sin(t))})`,
    shell,
  );
  const art = group(
    g.tall ? 'translate(538 1010) scale(1.16)' : 'translate(1380 555) scale(1.06)',
    group(`translate(238 ${round(-243 + 40 * sin(t))}) rotate(${round(t * 16)})`, fruit) +
      group('translate(-139 -227) rotate(22) scale(.86)', leaf) +
      can +
      group(
        `translate(-244 ${round(241 + 28 * cos(t))}) rotate(${round(-t * 25)}) scale(1.17)`,
        fruit,
      ) +
      group('translate(200 249) rotate(121) scale(.72)', leaf) +
      spark(-303, -46, 42, '#fff') +
      spark(315, 113, 55, '#fff'),
  );
  return poster(ctx, g, ground + bubbles + art, {
    style: 'font-weight:1000;letter-spacing:-.05em',
    small: 'font-weight:900',
  });
}
