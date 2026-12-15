
function letterboxLayout(ctx) {
  const ratio = ctx.props.barHeightRatio ?? (ctx.height > ctx.width ? 0.065 : 0.095);
  const full = ctx.height * ratio;
  const shown = full * Math.min(ease(ctx.progress / 0.08), ease((1 - ctx.progress) / 0.08));
  return { full, shown };
}
export function renderFrame(ctx) {
  ctx.clear();
  const { full, shown } = letterboxLayout(ctx);
  if (!shown) return;
  const { width, height, props } = ctx;
  const g = ctx.ctx2d;
  const y = height - shown;
  g.save();
  g.fillStyle = 'rgba(0,0,0,' + (props.barOpacity ?? 0.92) + ')';
  g.fillRect(0, 0, width, shown);
  g.fillRect(0, y, width, shown);
  // 下边带两端按需容纳胶片和日期，为居中短句对称预留空间，使短句始终居中。
  g.beginPath();
  g.rect(0, y, width, shown);
  g.clip();
  const baseline = y + shown / 2;
  const unit = Math.min(width, height) / 1080;
  // 边带容得下一行字后再渐显，进退场都能看见完整字形。
  g.globalAlpha = ease((shown / full - 0.65) / 0.35);
  if (props.caption) line(g, props.caption, width / 2, baseline, width * (props.dateStamp || props.filmStock ? 0.52 : 0.90), Math.min(34 * unit, full * 0.43), 'serif', '#f5f1e8', 'center');
  if (props.filmStock) line(g, props.filmStock, width * 0.04, baseline, width * 0.18, Math.min(18 * unit, full * 0.29), 'monospace', '#a49f96', 'left');
  if (props.dateStamp) line(g, props.dateStamp, width * 0.96, baseline, width * 0.18, Math.min(22 * unit, full * 0.32), 'monospace', props.accentColor || ctx.theme.accent, 'right');
  g.restore();
}
export function measureElements(ctx) {
  const { shown } = letterboxLayout(ctx);
  if (!shown) return [];
  return [
    { id: 'letterbox-top', box: { x: 0, y: 0, width: ctx.width, height: shown }, opaqueBackdrop: false },
    { id: 'letterbox-bottom', box: { x: 0, y: ctx.height - shown, width: ctx.width, height: shown }, opaqueBackdrop: false },
  ];
}
