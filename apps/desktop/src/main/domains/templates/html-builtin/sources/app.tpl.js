/** 目标 ID 同时供光标、按压态和点击音效使用，入点按片段时长等比换算。 */
export function pointerPath(ctx) {
  const { activeIndex, items } = ctx.props;
  if (!Number.isInteger(activeIndex) || activeIndex < 0 || activeIndex >= items.length) {
    throw new Error('目标行超出设置项范围');
  }
  return [
    { at: ctx.durationSec * 0.09, x: 0.52, y: 0.32 },
    { at: ctx.durationSec * 0.38, target: 'setting-' + activeIndex, click: true },
  ];
}

function layout(ctx, g) {
  const { appName, stepBadge, headline, items, activeIndex, tip } = ctx.props;
  const w = g.tall ? g.span : 844;
  const left = g.tall ? g.x : g.x + g.span - w;
  const h = g.tall ? 760 : 686;
  const top = g.tall ? g.y + 404 : g.y + 38;
  const labelWidth = g.tall ? g.span : 734;
  const heading = esc(headline);
  const split = heading.indexOf('，') + 1;
  const breakAtComma =
    !g.tall && split > 0 && split < heading.length && Math.max(split, heading.length - split) <= 8;
  const title = breakAtComma ? heading.slice(0, split) + '<br>' + heading.slice(split) : heading;
  const rows = items
    .map((value, i) => {
      const id = 'setting-' + i;
      const age = ctx.ui?.since(id) ?? -1;
      const selected = i === activeIndex && age >= 0.075;
      const t = ctx.motion.smoothstep(0.075, 0.26, age);
      const warn = i === activeIndex && ctx.ui?.pressed(id);
      const badge = warn
        ? '<span class="pill" style="font-size:28px">避坑</span>'
        : selected
          ? '<span class="pill" style="font-size:28px">推荐</span>'
          : '';
      const track = `<div style="margin-left:24px;width:90px;padding:6px;background:${selected ? 'var(--key)' : 'var(--line)'};border-radius:30px">
      <div style="width:40px;height:40px;background:var(--base);border-radius:50%;margin-left:${38 * t}px"></div></div>`;
      return `<div class="row" style="height:${(h - 194) / items.length}px;border-top:2px solid var(--line);padding:0 20px;background:${selected ? 'var(--wash)' : 'transparent'}">
      ${text(value, w - 372, 42, selected ? 'font-weight:750' : '')}
      <div class="row">${badge}<div data-lt-id="${id}">${track}</div></div></div>`;
    })
    .join('');
  const header = `<div class="row" style="height:112px">${text(appName, w - 228, 52, 'font-weight:800')}<span style="color:var(--key);font-size:48px">•••</span></div>`;
  return [
    tile(
      'explain',
      [g.x, g.y + (g.tall ? 0 : 86), labelWidth, g.tall ? 350 : 556],
      'justify-content:space-evenly',
      `<span class="pill" style="font-size:34px">${esc(stepBadge)}</span>` +
        `<div style="font-size:${fit(headline, labelWidth * 1.9, g.tall ? 72 : 84)}px;white-space:normal;word-break:break-all;text-wrap:balance;font-weight:800">${title}</div>` +
        text(tip, labelWidth, 36, 'color:var(--soft)'),
    ),
    tile(
      'settings',
      [left, top, w, h],
      'padding:0 38px;border:3px solid var(--line);border-radius:54px;background:var(--base);box-shadow:inset 0 0 0 10px var(--wash)',
      header + rows,
    ),
  ];
}
