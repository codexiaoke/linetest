# 自定义确定性画面

先查 `inspect_clip` 的采用候选，返修时用 `read_custom_scene_source({ path })` 读取对应源码。用 `propose_custom_scene` 提交 `summary`、`takeId`、`label`、安全 `fileName`、`runtime`、`code` 和 JSON `props`。替换镜头传 `clipId` 新建候选；新镜头按目标轨填 `trackId`、`startTick` 与 `durationTicks`。宿主负责沙箱校验及 `scenes/.staging/`；在待审卡验收新候选。

## 实拍口播的透明包装

关键词用 `overlay_keyword_pop`，`keyword` 限 1–18 字，`kicker` 为角标，`badge` 为短徽章，`subtitle` 限 1–24 字。`placement` 可选 `top_left`、`top_right`（默认）、`top_center` 或 `lower_third`。

侧边要点用 `overlay_talking_callout`，`title` 限 1–22 字，`points` 填 1–4 条，每条需有 `label`，可附 `detail` 和 `highlight`。`placement` 可选 `left`、`right`（默认）或 `top_right`。`revealMode` 默认为 `stagger`，同时出现用 `all`，按词揭示用 `beats`。用（词起点 − 卡片起点）除以卡片时长，得到各要点在 `beats` 中严格递增的 0–1 进度。

在 `propose_scene_template` 指定真实叠加轨 ID，需要随词移动时用 `anchor` 挂靠已采用的旁白词。卡片沿用成片强调色，也可传十六进制 `accentColor`。竖屏侧卡靠上排列，抽帧复核人像、手势和字幕位置。

## 旅行与生活 Vlog

- 开场片名用 `overlay_vlog_title`（4 秒）。`title` 限 18 字，可附 36 字以内的 `subtitle` 和 28 字以内的 `meta`。`placement` 默认为 `center`，也可选 `top_left` 或 `bottom_left`。
- 转场交代地点用 `overlay_location_stamp`（3.5 秒）。`location` 限 20 字，可附 16 字以内的 `timeLabel` 和 24 字以内的 `caption`。`placement` 默认为 `top_left`，也可选 `top_right` 或 `bottom_left`。
- 无旁白段落用 `overlay_letterbox_caption`（5 秒）。底部居中的 `caption` 限 32 字，右侧的 `dateStamp` 限 18 字，两者均可省略。单侧黑边高度 `barHeightRatio` 为 0.06–0.14，横屏默认 0.095、竖屏默认 0.065，16:9 素材设为约 0.12175 可得到 2.35:1 的中央画幅；不透明度 `barOpacity` 为 0.55–1，默认 0.92。

三套均可用 `accentColor`（`#RGB` 或 `#RRGGBB`）覆盖成片强调色。片名与邮戳避开两行字幕；宽银幕模板将短句和日期放在底部黑边内。

## 三种运行时

- `svg` 适合线条、排版和矢量 HUD。导出 `evalFrame(ctx)` 返回 SVG 片段或 `{ svg, elements }`；`elements` 的 `box` 以画布像素提供可检查元素范围。以 `ctx.width`、`ctx.height` 计算位置，插入文本前转义 XML 字符。帧进度可直接驱动属性，例如让 `<rect>` 的宽度取 `ctx.width * 0.7 * ctx.progress`。
- `canvas2d` 适合多层光晕、数据管线和密集线条。可选 `setup(env)` 固定数据，导出 `renderFrame(ctx, state)`，逐帧使用 `ctx.ctx2d` 和 `ctx.clear()` 重画。
- `three` 适合空间架构、材质和运镜。用注入的 `env.THREE`、`env.addons` 和 `env.createComposer` 在 `setup(env)` 初始化，在 `renderFrame(ctx, state)` 以绝对帧求出镜头与物件状态。无后处理时可用 `ctx.render()`。使用宿主管理的场景与 composer；自己持有的额外资源可通过 `dispose(state)` 释放。

## 纯帧、取材与安全区

- 用 `frameIndex`（全片）、`localFrame`（片段内）、`progress`（0–1）、`totalFrames` 和有理数 `fps`。Canvas 2D、Three.js 还可读 `timeSec`。用 `ctx.motion.segment`、`ease`、`lerp`、`spring` 或 `project3D` 推导运动；在 `setup` 用 `env.rand` 或固定种子固化点阵。任意帧应能乱序重复求值，避免逐帧累加位置、时间或随机种子。
- 禁用外部 `import` / `require`、`Math.random`、`Date`、`performance`、定时器、`requestAnimationFrame`、CSS 自动过渡、网络与 DOM。SVG 避免脚本、`foreignObject` 和事件属性。
- Canvas 2D、Three.js 需要媒体时，在 `setup` 按作品内已登记素材 ID 调 `env.assets.loadImage`、`loadTexture` 或 `loadGltf`；提交前核对授权、模型及纹理完整性。
- 需要架构或叙事图标时，直接复用内置 48 枚 24×24 线性矢量图标，无需手写复杂路径：SVG 画面用 `ctx.icon(name, { x, y, size, color, strokeWidth, center: true })`，Canvas 2D 用 `ctx.drawIcon(name, x, y, size, { color, strokeWidth, center: true })`（完整清单见 `ctx.icons`；常用名：`cpu`、`gpu`、`memory`、`database`、`server`、`cloud`、`network`、`globe`、`code`、`terminal`、`git`、`layers`、`workflow`、`spark`、`brain`、`bot`、`bolt`、`rocket`、`shield`、`lock`、`key`、`search`、`chart`、`trending`、`clock`、`timer`、`gauge`、`play`、`mic`、`video`、`image`、`file`、`folder`、`check`、`alert`、`info`、`arrow_right`、`arrow_up`、`arrow_down`、`refresh`、`user`、`users`、`message`、`mail`、`star`、`target`、`flag`、`trophy`）。
- 颜色取成片 `theme`；横屏与竖屏分别构图。给画面边缘留 8–10%，底部留 18%（竖屏至少 20%）给字幕。先抽起点、峰值和终点，再乱序复查有变化的帧；Canvas 2D、Three.js 的内部文字和物体位置必须实际看图。

以下为可直接提交的 JavaScript 场景文件。每套按 `aspectRatio` 对应的实际宽高布局。

## Canvas 2D：层次光晕与请求管线

适合把「进入 → 命中 → 返回」讲成一个有方向的过程。背景光给空间感，脉冲经过节点时才亮起。

```js
export function setup(env) {
  const rng = env.motion.createRng('request-pipe');
  return {
    labels: ['入口', '缓存', '返回'],
    dots: Array.from({ length: 36 }, () => [rng.range(0.08, 0.92), rng.range(0.15, 0.75)]),
  };
}

export function renderFrame(ctx, state) {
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
export function setup({ props }) {
  const values = Array.isArray(props.values)
    ? props.values.filter((value) => typeof value === 'number' && Number.isFinite(value))
    : [];
  return { values: values.length > 1 ? values : [0.16, 0.32, 0.28, 0.61, 0.68, 0.87] };
}

export function renderFrame(ctx, state) {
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

## Three.js：PBR 架构节点、推进运镜与 Bloom

三节点在横屏沿水平轴排列，竖屏改纵列。光沿连线推进，转场可用低强度 Bloom 点亮目标节点。解释标签来自单独字幕或叠加轨。

```js
export function setup(env) {
  const { THREE, addons, scene, camera, theme, createComposer, width, height } = env;
  const portrait = width < height;
  const step = portrait ? 1.24 : 1.42;
  scene.background = new THREE.Color(theme.background);
  const key = new THREE.DirectionalLight(0xffffff, 2.5);
  key.position.set(3, 5, 4);
  const rim = new THREE.DirectionalLight(theme.accent, 2.0);
  rim.position.set(-3, -1, -3);
  scene.add(key, rim, new THREE.HemisphereLight(0xffffff, 0x36405a, 0.8));

  const geometry = new addons.RoundedBoxGeometry(0.78, 0.78, 0.68, 4, 0.14);
  const nodes = [-1, 0, 1].map((i) => {
    const material = new THREE.MeshStandardMaterial({
      color: theme.accent,
      emissive: theme.accent,
      emissiveIntensity: 0.16,
      metalness: 0.38,
      roughness: 0.3,
    });
    const node = new THREE.Mesh(geometry, material);
    node.position.set(portrait ? 0 : i * step, (portrait ? -i * step : 0) + 0.36, 0);
    scene.add(node);
    return node;
  });

  const [first, middle, last] = nodes;
  const points = [first, middle, last].map((node) => node.position.clone().setZ(-0.2));
  const edge = new THREE.BufferGeometry().setFromPoints(points);
  scene.add(new THREE.Line(edge, new THREE.LineBasicMaterial({ color: theme.accent })));
  const signal = new THREE.Mesh(
    new THREE.SphereGeometry(0.075, 16, 12),
    new THREE.MeshBasicMaterial({ color: theme.foreground }),
  );
  scene.add(signal);
  const composer = createComposer(scene, camera, {
    bloom: { strength: 0.38, radius: 0.32, threshold: 0.62 },
  });
  return { nodes, signal, composer };
}

export function renderFrame(ctx, state) {
  const { camera, width, height, progress, motion } = ctx;
  const portrait = width < height;
  const p = motion.ease('easeInOutCubic', motion.segment(progress, 0.12, 0.86));
  const [first, , last] = state.nodes;
  state.signal.position.lerpVectors(first.position, last.position, p);
  state.signal.position.z = 0.49;
  state.nodes.forEach((node, i) => {
    const focus = 1 - motion.clamp(Math.abs(p * 2 - i), 0, 1);
    node.material.emissiveIntensity = 0.16 + 0.62 * focus;
    node.rotation.set(0.16, motion.lerp(-0.22, 0.24, p), 0);
  });
  camera.position.set(
    motion.lerp(0.55, 0.04, p),
    motion.lerp(0.7, 0.2, p),
    motion.lerp(6.7, portrait ? 6.05 : 5.3, p),
  );
  camera.lookAt(0, portrait ? 0.08 : 0, 0);
  // 固定后处理时间步，确保重复抽取同一帧时效果一致。
  state.composer.render(0);
}
```
