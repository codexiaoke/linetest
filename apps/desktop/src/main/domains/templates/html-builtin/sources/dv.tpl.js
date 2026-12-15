function layout(ctx, g) {
  const { sceneLabel, timecodePrefix, isoText, batteryPct } = ctx.props;
  const pad = (v) => String(v).padStart(2, '0');
  const fps = ctx.fps.numerator / ctx.fps.denominator;
  const second = Math.floor(ctx.timeSec ?? ctx.localFrame / fps);
  const frames = Math.max(0, ctx.localFrame - Math.ceil(second * fps));
  const code = [Math.floor(second / 3600), Math.floor(second / 60) % 60, second % 60, frames]
    .map(pad)
    .join(':');
  const lit = Math.floor((ctx.frameIndex * 2) / fps) % 2 === 0;
  const rec = `<div class="row"><span style="width:24px;height:24px;border-radius:50%;background:${lit ? '#ef3943' : 'var(--line)'}"></span>REC ${text(sceneLabel, 168, 30)}</div>`;
  if (!Number.isInteger(batteryPct) || batteryPct < 0 || batteryPct > 100) {
    throw new Error('电量百分比须为 0 到 100 的整数');
  }
  const pct = batteryPct;
  const battery = `<div class="row">${pct}%<div style="width:96px;height:36px;border:3px solid var(--ink);padding:4px"><div style="height:100%;width:${pct}%;background:var(--key)"></div></div></div>`;
  const labels = [rec, battery, text(timecodePrefix + ' ' + code, 372, 32), text(isoText, 180, 32)];
  return labels.map((label, i) => {
    const right = i % 2 === 1,
      bottom = i >= 2;
    const w = right ? 262 : 446;
    const x = right ? g.x + g.span - w : g.x;
    const y = bottom ? g.bottom - 104 : g.y;
    const edge = `border-${bottom ? 'bottom' : 'top'}:4px solid var(--ink);border-${right ? 'right' : 'left'}:4px solid var(--ink)`;
    const corner = `<div style="position:absolute;${right ? 'right' : 'left'}:0;${bottom ? 'bottom' : 'top'}:0;width:60px;height:60px;${edge}"></div>`;
    const readout = `<div class="mono" style="background:var(--stock);text-align:center;font-size:32px;padding:12px 16px;font-weight:700">${label}</div>`;
    return tile(
      'corner-' + i,
      [x, y, w, 104],
      `padding-${right ? 'right' : 'left'}:20px;padding-${bottom ? 'bottom' : 'top'}:20px;justify-content:${bottom ? 'flex-start' : 'flex-end'}`,
      corner + readout,
    );
  });
}
