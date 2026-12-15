__LT_HEADER__
__LT_PRELUDE____LT_LAYOUT____LT_BODY__
export function renderFrame(ctx) {
  ctx.clear();
  const { box, unit, w, h, alpha, entry } = layout(ctx);
  if (!alpha) return;
  const g = ctx.ctx2d;
  g.save();
  g.translate(box.x, box.y);
  g.scale(unit, unit);
  // 文字和纸张已留出阴影空间，最外层的模糊采样也限制在上报框内。
  g.beginPath();
  g.rect(0, 0, w, h);
  g.clip();
  g.globalAlpha = alpha;
  g.shadowColor = 'rgba(6,10,16,.55)';
  g.shadowBlur = 18 * unit;
  __LT_DRAW__(g, ctx.props, w, h, ctx.props.accentColor || ctx.theme.accent, ctx.theme.fontFamily, entry, unit);
  g.restore();
}
export function measureElements(ctx) {
  const { box, alpha } = layout(ctx);
  return alpha ? [{ id: '__LT_TEMPLATE_ID__', box, opaqueBackdrop: false }] : [];
}
