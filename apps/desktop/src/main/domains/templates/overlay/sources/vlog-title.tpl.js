
function contentSize(props, available) {
  const textWidth = Math.max(
    props.title.length * 84,
    (props.subtitle || '').length * 33,
    (props.meta || '').length * 23,
    (props.chapter || '').length * 26,
  );
  return {
    w: Math.min(available * 0.86, Math.max(360, textWidth + 80)),
    h: 164 + (props.chapter ? 42 : 0) + (props.subtitle ? 44 : 0) + (props.meta ? 34 : 0),
  };
}
function drawVlogTitle(g, props, w, h, accent, family, entry) {
  const center = props.placement === 'center';
  const align = center ? 'center' : 'left';
  const x = center ? w / 2 : 40;
  const topShift = props.chapter ? 42 : 0;
  if (props.chapter) {
    g.letterSpacing = '3px';
    line(g, props.chapter, x, 24, w - 80, 22, 'monospace', accent, align);
    g.letterSpacing = '0px';
  }
  const ruleCenter = center ? x : x + 46;
  const half = 46 * entry;
  g.fillStyle = accent;
  g.fillRect(ruleCenter - half, 29 + topShift, half * 2, 2.5);
  line(g, props.title, x, 96 + topShift, w - 80, 84, 'serif', '#fffaf0', align);
  if (props.subtitle) {
    g.letterSpacing = '4px';
    line(g, props.subtitle, x, 162 + topShift, w - 80, 27, family, '#f9f3e9', align);
    g.letterSpacing = '0px';
  }
  if (props.meta) line(g, props.meta, x, h - 34, w - 80, 20, 'monospace', '#efe6d6', align);
}
