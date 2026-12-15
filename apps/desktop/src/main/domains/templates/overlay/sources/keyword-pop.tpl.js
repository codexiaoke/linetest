
function keywordLines(props, w) {
  return lineCount(props.keyword, w - 49, 40);
}
function contentHeight(props, w) {
  return 78 + 44 * (keywordLines(props, w) - 1) + (props.kicker || props.badge ? 40 : 0) + (props.subtitle ? 25 * lineCount(props.subtitle, w - 49, 22) : 0);
}
function drawContent(g, props, w, accent, family) {
  let y = 21;
  if (props.badge || props.kicker) {
    let left = 24;
    if (props.badge) {
      panel(g, left, y, 66, 29, 14, 'rgba(255,255,255,.14)');
      drawText(g, props.badge, left + 10, y + 3, 46, 20, 1, 700, ink, family);
      left += 78;
    }
    if (props.kicker) drawText(g, props.kicker, left, y + 3, w - left - 24, 21, 1, 600, muted, family);
    y += 40;
  }
  panel(g, 12, y + 4, 4, 36, 2, accent);
  drawText(g, props.keyword, 25, y, w - 49, 40, keywordLines(props, w), 750, ink, family);
  if (props.subtitle) drawText(g, props.subtitle, 25, y + 44 * keywordLines(props, w), w - 49, 22, lineCount(props.subtitle, w - 49, 22), 450, muted, family);
}