
function layout(ctx) {
  const { width, height, props, progress } = ctx;
  const unit = Math.min(width, height) / 1080;
  const { w, h } = contentSize(props, width / unit);
  const bottom = height * ((height > width ? __LT_SUB_PORTRAIT__ : __LT_SUB_LANDSCAPE__) - 0.04);
  const entry = ease(progress / 0.14);
  const alpha = Math.min(entry, ease((1 - progress) / 0.14));
  const margin = width * 0.06;
  let x = margin;
  let y = height * 0.135;
  if (props.placement === 'center') {
    x = (width - w * unit) / 2;
    y = (height - h * unit) / 2;
  }
  if (props.placement.endsWith('_right')) x = width - margin - w * unit;
  if (props.placement.startsWith('bottom_')) y = bottom - (h + 16) * unit;
  y = Math.min(bottom - h * unit, y + (1 - entry) * 16 * unit);
  return { box: { x, y, width: w * unit, height: h * unit }, unit, w, h, alpha, entry };
}
