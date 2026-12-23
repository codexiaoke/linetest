# Canvas 2D 代码配方

可直接提交的 JavaScript 场景文件，每套按画幅实际宽高布局。颜色取自 `ctx.theme`，先按画面方案设好作品主题，见 `styles.md`。

## Canvas 2D：层次光晕与请求管线

适合把「进入 → 命中 → 返回」讲成一个有方向的过程。背景光给空间感，脉冲经过节点时才亮起。

```js
function setup(env) {
  const rng = env.motion.createRng('request-pipe');
  return {
    labels: ['入口', '缓存', '返回'],
    dots: Array.from({ length: 36 }, () => [rng.range(0.08, 0.92), rng.range(0.15, 0.75)]),
  };
}
function renderFrame(ctx, state) {
  const { ctx2d: g, clear, width: w, height: h, progress, theme, motion } = ctx;
  const size = Math.min(w, h);
  const portrait = w < h;
  const start = portrait ? h * 0.29 : w * 0.2;
  const end = portrait ? h * 0.68 : w * 0.8;
  const at = (p) => {
    const axis = motion.lerp(start, end, p);
    return portrait ? [w * 0.43, axis] : [axis, h * 0.47];
  };
  const [midX, midY] = at(0.5);
  const [startX, startY] = at(0);
  const [endX, endY] = at(1);
  const sweep = motion.ease('smooth', motion.segment(progress, 0.1, 0.82));
  const [dotX, dotY] = at(sweep);
  clear(theme.background);
  g.save();
  const wash = g.createRadialGradient(midX, midY, 0, midX, midY, size * 0.5);
  wash.addColorStop(0, motion.withAlpha(theme.accent, 0.19));
  wash.addColorStop(1, motion.withAlpha(theme.accent, 0));
  g.fillStyle = wash;
  g.fillRect(0, 0, w, h);
  g.fillStyle = motion.withAlpha(theme.foreground, 0.23);
  for (const [x, y] of state.dots) g.fillRect(w * x, h * y, size * 0.002, size * 0.002);
  g.lineCap = 'round';
  g.lineWidth = size * 0.007;
  g.strokeStyle = motion.withAlpha(theme.accent, 0.24);
  g.beginPath();
  g.moveTo(startX, startY);
  g.lineTo(endX, endY);
  g.stroke();
  g.strokeStyle = theme.accent;
  g.beginPath();
  g.moveTo(startX, startY);
  g.lineTo(dotX, dotY);
  g.stroke();
  g.textAlign = portrait ? 'left' : 'center';
  g.textBaseline = 'middle';
  g.font = `600 ${Math.round(size * 0.045)}px ${theme.fontFamily}`;
  state.labels.forEach((label, i) => {
    const [x, y] = at(i / 2);
    g.fillStyle = sweep >= i / 2 ? theme.accent : theme.foreground;
    g.beginPath();
    g.arc(x, y, size * 0.011, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = theme.foreground;
    g.fillText(label, x + (portrait ? size * 0.05 : 0), y + (portrait ? 0 : size * 0.065));
  });
  g.shadowColor = theme.accent;
  g.shadowBlur = size * 0.035;
  g.fillStyle = theme.foreground;
  g.beginPath();
  g.arc(dotX, dotY, size * 0.006, 0, Math.PI * 2);
  g.fill();
  g.restore();
}
```

## Canvas 2D：信息图卡片与曲线

画一条随进度揭示的曲线。用 `props.values` 传入已经归一化到 0–1 的真实样本；未传时默认样本只用于试镜。发布前给真实指标加单位、来源与时间范围。

```js
function setup({ props }) {
  const values = (Array.isArray(props.values) ? props.values : []).filter(
    (v) => typeof v === 'number' && Number.isFinite(v),
  );
  return { values: values.length > 1 ? values : [0.16, 0.32, 0.28, 0.61, 0.68, 0.87] };
}
function renderFrame(ctx, state) {
  const { ctx2d: g, clear, width: w, height: h, progress, theme, motion } = ctx;
  const size = Math.min(w, h);
  const portrait = w < h;
  const left = w * (portrait ? 0.1 : 0.16);
  const right = w - left;
  const x0 = left + size * 0.06;
  const x1 = right - size * 0.06;
  const y0 = h * 0.42;
  const y1 = h * 0.66;
  const yAt = (value) => motion.lerp(y1, y0, motion.clamp(value, 0, 1));
  clear(theme.background);
  g.save();
  g.fillStyle = motion.withAlpha(theme.foreground, 0.06);
  g.strokeStyle = motion.withAlpha(theme.foreground, 0.18);
  g.lineWidth = size * 0.002;
  g.beginPath();
  g.roundRect(left, h * 0.22, right - left, h * 0.52, size * 0.028);
  g.fill();
  g.stroke();
  g.fillStyle = theme.foreground;
  g.font = `700 ${Math.round(size * 0.055)}px ${theme.fontFamily}`;
  g.textBaseline = 'middle';
  g.fillText('趋势变化', x0, h * 0.3);
  for (const ratio of [0, 0.25, 0.5, 0.75, 1]) {
    const y = yAt(ratio);
    g.beginPath();
    g.moveTo(x0, y);
    g.lineTo(x1, y);
    g.stroke();
  }
  const values = state.values;
  const last = values.length - 1;
  const step = motion.ease('easeInOutCubic', motion.segment(progress, 0.12, 0.84)) * last;
  const i = Math.floor(step);
  const x = motion.lerp(x0, x1, step / last);
  const y = motion.lerp(yAt(values[i]), yAt(values[Math.min(last, i + 1)]), step - i);
  g.strokeStyle = theme.accent;
  g.lineWidth = size * 0.006;
  g.lineJoin = 'round';
  g.beginPath();
  g.moveTo(x0, yAt(values[0]));
  for (let j = 1; j <= i; j += 1) g.lineTo(motion.lerp(x0, x1, j / last), yAt(values[j]));
  g.lineTo(x, y);
  g.stroke();
  g.fillStyle = theme.accent;
  g.beginPath();
  g.arc(x, y, size * 0.009, 0, Math.PI * 2);
  g.fill();
  g.restore();
}
```
