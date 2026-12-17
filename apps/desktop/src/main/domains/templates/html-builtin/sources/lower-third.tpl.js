function layout(ctx, g) {
  const { placement = 'bottom_left', name, role = '', badge = '' } = ctx.props;
  const p = enter(ctx, 0.02, 0.34);
  if (p <= 0) return [];
  const fade = exitFade(ctx);
  const op = Math.max(0.12, p * fade);
  const hasRole = String(role).trim().length > 0;
  const hasBadge = String(badge).trim().length > 0;
  const w = g.tall ? 540 : 620;
  const h = hasRole ? 148 : 104;
  const isRight = placement.endsWith('right');
  const isTop = placement.startsWith('top');
  const x = isRight ? g.x + g.span - w : g.x;
  const y = isTop ? g.y + 8 : g.bottom - h - 18;
  const slideX = (isRight ? 1 : -1) * 30 * (1 - p);
  const barH = Math.round(h * 0.62 * p);

  const badgeHtml = hasBadge
    ? `<span class="pill" style="font-size:22px;padding:.24em .68em">${esc(badge)}</span>`
    : '';
  const nameMaxW = w - (hasBadge ? 236 : 96);
  const nameRow = `<div class="hstack" style="gap:16px">${text(name, nameMaxW, 46, 'font-weight:900;letter-spacing:-.02em')}${badgeHtml}</div>`;
  const roleRow = hasRole
    ? text(role, w - 96, 28, 'color:var(--soft);font-weight:600;margin-top:8px')
    : '';

  return [
    tile(
      'lower-third',
      [x + slideX, y, w, h],
      `background:var(--glass);border:1.5px solid var(--border);border-radius:22px;padding:18px 28px 18px 34px;box-shadow:var(--shadow);opacity:${op.toFixed(3)}`,
      `<div style="position:absolute;left:12px;top:${Math.round((h - barH) / 2)}px;width:8px;height:${barH}px;border-radius:999px;background:var(--key)"></div>` +
        nameRow +
        roleRow,
    ),
  ];
}
