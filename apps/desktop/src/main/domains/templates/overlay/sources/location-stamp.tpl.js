
function contentSize(props, available) {
  const textWidth = Math.max(props['location'].length * 36, ((props.timeLabel || '').length + 2) * 20, (props.caption || '').length * 23);
  return { w: Math.min(available * 0.72, Math.max(182, textWidth + 74)), h: 82 + (props.timeLabel ? 30 : 0) + (props.caption ? 32 : 0) };
}
function drawLocationStamp(g, props, w, h, accent, family, entry) {
  g.fillStyle = accent;
  g.fillRect(18, 18, 3, (h - 36) * entry);
  const x = 39;
  const nameY = props.timeLabel ? 70 : 40;
  if (props.timeLabel) line(g, '• ' + props.timeLabel, x, 32, w - 72, 20, 'monospace', '#f1e7d5', 'left');
  line(g, props['location'], x, nameY, w - 72, 36, family, '#fffaf0', 'left');
  if (props.caption) line(g, props.caption, x, nameY + 36, w - 72, 23, family, '#eee7db', 'left');
}
