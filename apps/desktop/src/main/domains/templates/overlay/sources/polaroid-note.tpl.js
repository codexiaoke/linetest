
function noteLines(note) {
  if (!note) return [];
  const chars = Array.from(note);
  if (chars.length <= 15) return [note];
  return [chars.slice(0, 15).join(''), chars.slice(15, 30).join('')];
}
function paperSize(props) {
  const lines = noteLines(props.note);
  return { width: 384, height: 114 + lines.length * 34 + (props.date ? 36 : 0) };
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
  g.shadowColor = 'rgba(40,30,20,.32)';
  g.shadowBlur = 12 * unit;
  g.shadowOffsetY = 5 * unit;
  g.fillStyle = '#faf4e7';
  g.fillRect(0, 0, pw, ph);
  g.shadowColor = 'transparent';
  g.fillStyle = 'rgba(205,187,150,.78)';
  g.fillRect(pw / 2 - 45, -10, 90, 22);
  line(g, props.title, 26, 53, pw - 52, 34, '"Kaiti SC","STKaiti","KaiTi","Noto Serif CJK SC",serif', '#3d322b', 'left');
  g.fillStyle = '#d7cbba';
  g.fillRect(26, 84, pw - 52, 1.5);
  noteLines(props.note).forEach((row, idx) => {
    line(g, row, 26, 112 + idx * 32, pw - 52, 22, family, '#65594c', 'left');
  });
  if (props.date) {
    g.save();
    g.fillStyle = accent;
    g.globalAlpha *= 0.22;
    g.fillRect(pw - 193, ph - 37, 167, 25);
    g.restore();
    line(g, props.date, pw - 32, ph - 24, 154, 16, 'monospace', '#675446', 'right');
  }
}
