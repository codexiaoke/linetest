
function rowHeight(point) { return point.detail ? 63 : 39; }
function headingHeight(props, w) { return 31 * lineCount(props.title, w - 60, 28); }
function contentHeight(props, w) {
  return 31 + headingHeight(props, w) + props.points.reduce((sum, point) => sum + rowHeight(point), 0);
}
function drawContent(g, props, w, accent, family, progress) {
  panel(g, 20, 21, 4, 30, 2, accent);
  drawText(g, props.title, 35, 18, w - 60, 28, lineCount(props.title, w - 60, 28), 700, ink, family);
  let y = 23 + headingHeight(props, w);
  const beats = props.revealMode === 'beats' ? (props.beats || []) : [];
  props.points.forEach((point, i) => {
    const lastBeat = beats.length ? beats[beats.length - 1] : 0;
    const at = beats[i] ?? (beats.length
      ? lastBeat + (1 - lastBeat) * (i - beats.length + 1) / (props.points.length - beats.length + 1)
      : 0.68 * i / props.points.length);
    const alpha = props.revealMode === 'all' ? 1 : clamp((progress - at) / 0.055);
    if (alpha > 0) {
      g.save();
      g.globalAlpha *= alpha;
      const x = 42 + (1 - alpha) * 8;
      panel(g, 22, y + 10, point.highlight ? 11 : 7, 5, 2.5, point.highlight ? accent : muted);
      drawText(g, point.label, x, y, w - x - 24, 24, 1, point.highlight ? 750 : 550, ink, family);
      if (point.detail) drawText(g, point.detail, x, y + 30, w - x - 24, 20, 1, 450, muted, family);
      g.restore();
    }
    y += rowHeight(point);
  });
}