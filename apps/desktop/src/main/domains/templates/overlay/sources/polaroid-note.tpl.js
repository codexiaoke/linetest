
function paperSize(props) {
  return { width: 384, height: 114 + (props.note ? 40 : 0) + (props.date ? 32 : 0) };
}
function contentSize(props) {
  const paper = paperSize(props);
  const angle = Math.abs(props.tiltDegrees) * Math.PI / 180;
  // 留出胶带、投影，再求旋转后的外接框。
  const w = paper.width + 48;
  const h = paper.height + 56;
  return { w: w * Math.cos(angle) + h * Math.sin(angle), h: h * Math.cos(angle) + w * Math.sin(angle) };
}
function drawPolaroidNote(g, props, w, h, accent, family, entry, unit) {
  const paper = paperSize(props);
  const pw = paper.width;
  const ph = paper.height;
  g.translate(w / 2, h / 2);
  g.rotate(props.tiltDegrees * Math.PI / 180);
  g.translate(-pw / 2, -ph / 2);
  g.shadowColor = 'rgba(40,30,20,.30)';
  g.shadowBlur = 10 * unit;
  g.shadowOffsetY = 4 * unit;
  g.fillStyle = '#faf4e7';
  g.fillRect(0, 0, pw, ph);
  g.shadowColor = 'transparent';
  g.fillStyle = 'rgba(205,187,150,.76)';
  g.fillRect(pw / 2 - 45, -10, 90, 22);
  line(g, props.title, 26, 53, pw - 52, 35, '"Kaiti SC","STKaiti",cursive', '#3d322b', 'left');
  g.fillStyle = '#d7cbba';
  g.fillRect(26, 84, pw - 52, 1.5);
  if (props.note) line(g, props.note, 26, 112, pw - 52, 22, family, '#65594c', 'left');
  if (props.date) {
    g.save();
    g.fillStyle = accent;
    g.globalAlpha *= 0.22;
    g.fillRect(pw - 193, ph - 37, 167, 25);
    g.restore();
    line(g, props.date, pw - 32, ph - 24, 154, 16, 'monospace', '#675446', 'right');
  }
}
