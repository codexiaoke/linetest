
function contentSize(props, available) {
  const textWidth = Math.max(props.title.length * 68, props.chapter.length * 33, (props.subtitle || '').length * 25);
  return { w: Math.min(available * 0.86, Math.max(360, textWidth + 88)), h: 208 + (props.subtitle ? 37 : 0) };
}
function drawChapterCard(g, props, w, h, accent, family, entry) {
  const center = props.placement === 'center';
  const x = center ? w / 2 : 44;
  const align = center ? 'center' : 'left';
  g.letterSpacing = '5px';
  line(g, props.chapter.toUpperCase(), x, 38, w - 88, 25, 'monospace', '#f5e8ce', align);
  g.letterSpacing = '0px';
  const mid = center ? x : x + 62;
  g.fillStyle = accent;
  g.fillRect(mid - 62 * entry, 81, 124 * entry, 2);
  line(g, props.title, x, 144, w - 88, 68, 'serif', '#fffaf0', align);
  if (props.subtitle) line(g, props.subtitle, x, 204, w - 88, 24, family, '#f1e7d9', align);
}
