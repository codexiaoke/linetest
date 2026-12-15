
function ease(value) {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}
function line(g, text, x, y, maxWidth, size, family, color, align) {
  g.font = size + 'px ' + family;
  g.fillStyle = color;
  g.textAlign = align;
  g.textBaseline = 'middle';
  g.fillText(text, x, y, maxWidth);
}
