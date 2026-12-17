
function cameraLayout(ctx) {
  const { width, height, props } = ctx;
  const unit = Math.min(width, height) / 1080;
  const inset = width * 0.06;
  const top = height * 0.135;
  const bottom = height * Math.min(0.865, (height > width ? __LT_SUB_PORTRAIT__ : __LT_SUB_LANDSCAPE__) - 0.04);
  const cap = (width / 2 - inset) / unit - 12;
  const batExtra = props.showBattery ? 58 : 0;
  const rightW = props.cameraLabel
    ? Math.min(cap, props.cameraLabel.length * 23 + 46 + batExtra)
    : props.showBattery
      ? 92
      : 32;
  const metaW = props.meta ? Math.min(cap, props.meta.length * 21 + 46) : 32;
  const boxes = [
    { x: inset, y: top, width: 226 * unit, height: 49 * unit },
    { x: width - inset - rightW * unit, y: top, width: rightW * unit, height: 49 * unit },
    { x: inset, y: bottom - 49 * unit, width: metaW * unit, height: 49 * unit },
    { x: width - inset - 32 * unit, y: bottom - 49 * unit, width: 32 * unit, height: 49 * unit }
  ];
  if (props.showCrosshair) boxes.push({ x: width / 2 - 12 * unit, y: height / 2 - 12 * unit, width: 24 * unit, height: 24 * unit });
  return { boxes, unit, alpha: Math.min(ease(ctx.progress / 0.08), ease((1 - ctx.progress) / 0.08)) };
}
export function renderFrame(ctx) {
  ctx.clear();
  const { boxes, unit, alpha } = cameraLayout(ctx);
  if (!alpha) return;
  const g = ctx.ctx2d;
  const props = ctx.props;
  // 以片段本地时间驱动闪灯和 24 小时制时间码，逐帧跳转无需保留状态。
  const seconds = Math.floor(ctx.timeSec + props.timecodeOffsetSec) % 86400;
  const timecode = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
  boxes.forEach((box, i) => {
    g.save();
    g.translate(box.x, box.y);
    g.scale(unit, unit);
    g.globalAlpha = alpha;
    const w = box.width / unit;
    const h = box.height / unit;
    g.fillStyle = props.accentColor || '#f2ead9';
    if (i === 4) {
      g.fillRect(0, 11, 24, 2);
      g.fillRect(11, 0, 2, 24);
    } else {
      const left = i % 2 === 0;
      const top = i < 2;
      if (i === 0 || (i === 1 && (props.cameraLabel || props.showBattery)) || (i === 2 && props.meta)) {
        g.save();
        g.fillStyle = 'rgba(10,14,22,0.42)';
        g.beginPath();
        g.roundRect(4, 5, w - 8, h - 10, 8);
        g.fill();
        g.restore();
      }
      g.fillStyle = props.accentColor || '#f2ead9';
      g.fillRect(left ? 0 : w - 30, top ? 0 : h - 2, 30, 2);
      g.fillRect(left ? 0 : w - 2, top ? 0 : h - 30, 2, 30);
      if (i === 0) {
        if (Math.floor(ctx.timeSec * 2) % 2 === 0) {
          g.beginPath();
          g.arc(22, 24, 5.5, 0, Math.PI * 2);
          g.fillStyle = '#f25e51';
          g.fill();
        }
        line(g, 'REC ' + timecode, 37, 25, w - 42, 22, 'monospace', '#fff8ea', 'left');
      }
      if (i === 1) {
        const textRight = props.showBattery ? w - 68 : w - 20;
        if (props.cameraLabel) line(g, props.cameraLabel, textRight, 25, textRight - 14, 22, 'monospace', '#fff8ea', 'right');
        if (props.showBattery) {
          g.strokeStyle = '#fff8ea';
          g.lineWidth = 2;
          g.strokeRect(w - 56, 15, 34, 18);
          g.fillStyle = '#fff8ea';
          g.fillRect(w - 22, 20, 4, 8);
          g.fillStyle = '#4ade80';
          g.fillRect(w - 52, 19, 22, 10);
        }
      }
      if (i === 2 && props.meta) line(g, props.meta, 20, h - 23, w - 32, 20, 'monospace', '#f2ead9', 'left');
    }
    g.restore();
  });
}
export function measureElements(ctx) {
  const { boxes, alpha } = cameraLayout(ctx);
  return alpha ? boxes.map((box, i) => ({ id: 'camera-rec-' + i, box, opaqueBackdrop: false })) : [];
}
