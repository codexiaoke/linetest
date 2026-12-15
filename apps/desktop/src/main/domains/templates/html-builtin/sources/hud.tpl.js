function layout(ctx, g) {
  const { placement, moduleName, metrics, codeTag } = ctx.props;
  const w = g.tall ? 354 : 470;
  const h = 172 + metrics.length * 102;
  const x = placement === 'left' ? g.x : g.x + g.span - w;
  const p = ctx.motion.beat(ctx.progress, 0, 0.16);
  if (p === 0) return [];
  const rows = metrics
    .map((s, i) => {
      const [name, value] = String(s).split('|');
      if (!name || !value) throw new Error('技术参数须填写指标与读数');
      const t = ctx.motion.smoothstep(i * 0.075, 0.3 + i * 0.075, ctx.progress);
      const level = String(value)
        .trim()
        .match(/^([0-9]+(?:\.[0-9]+)?)%$/);
      const amount = level ? ctx.motion.clamp(parseFloat(level[1]) / 100) : 1;
      return `<div style="height:102px;padding-top:22px">
      <div class="row">${text(name, w * 0.32, 30)}<span class="mono" style="font-size:${fit(value, w * 0.43, 38)}px;color:var(--key);font-weight:700">${esc(value)}</span></div>
      <div style="height:6px;margin-top:14px;background:linear-gradient(90deg,var(--key) ${100 * t * amount}%,var(--line) 0)"></div></div>`;
    })
    .join('');
  const header = `<div class="row">${text(moduleName, w - 130, 40, 'font-weight:800')}<span style="color:var(--hot);font-size:38px">⌁</span></div>`;
  return [
    tile(
      'readout',
      [x, g.tall ? 446 : 176 + 24 * (1 - p), w, h],
      `background:var(--stock);padding:0 24px;border:2px solid var(--key);opacity:${p}`,
      header +
        rows +
        `<div class="mono" style="margin-top:14px;font-size:${fit(codeTag, w - 60, 26)}px;color:var(--soft)">${esc(codeTag)}</div>`,
    ),
  ];
}
