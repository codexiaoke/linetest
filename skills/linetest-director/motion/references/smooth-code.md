# 流畅动画的写法

下面的片段以 SVG 运行时为例，返回字符串拼接的 `<g>`。HTML 运行时把 `transform` 和 `opacity` 写进 `style` 即可，思路相同。示例里的秒数都是片段内时间，按实际词戳替换。

## 通用工具

```js
const M = ctx.motion;
const t = ctx.timeSec;
const total = (ctx.totalFrames * ctx.fps.denominator) / ctx.fps.numerator;

// 入场进度 0→1：弹簧起步快、带惯性落定，在 at + dur 严格停稳。snappy 轻微回弹，gentle 不回弹
const enter = (at, dur = 0.45, preset = 'snappy') => M.spring(t, at, { preset, durationSec: dur });
// 物体从一处移到另一处的进度 0→1，不回弹
const move = (at, dur = 0.6) => M.spring(t, at, { preset: 'gentle', durationSec: dur });
// 退场进度 1→0：离场不需要惯性，用缓动干脆收掉
const leave = (at, dur = 0.3) => 1 - M.beat(t, at, dur, 'easeInOutCubic');
// 完整生命周期：入场、停留、退场，返回当前透明度
const life = (inAt, outAt, inDur = 0.45, outDur = 0.3) =>
  Math.min(1, enter(inAt, inDur, 'gentle'), leave(outAt, outDur));

// 一个属性分几段变化时，用 interpolate 写成一条曲线，例如推近再拉回
const zoom = M.interpolate(t, [3, 3.6, 6, 6.6], [1, 1.3, 1.3, 1], {
  ease: ['easeInOutCubic', 'linear', 'easeInOutCubic'],
});

// 透明度为 0 时整组不画，可见时才输出；deg 是旋转角度
const layer = (opacity, x, y, body, scale = 1, deg = 0) =>
  opacity <= 0.001
    ? ''
    : `<g opacity="${opacity.toFixed(3)}" transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${scale.toFixed(4)}) rotate(${deg.toFixed(2)})">${body}</g>`;
```

## 段落先出后进，替代 if/else 硬切

```js
// 第二段从 12.2 秒开始。A 在 11.95–12.25 秒退场，B 在 12.15–12.6 秒入场，只交叠 0.1 秒且此时 A 已接近透明
const SWITCH = 12.2;
const a = leave(SWITCH - 0.25, 0.3);
const b = enter(SWITCH - 0.05, 0.45);

let out = '';
out += layer(a, -60 * (1 - a), 0, sectionA()); // A 向左退出
out += layer(b, 60 * (1 - b), 0, sectionB()); // B 从右进入

// 两段共有的角色放在分支外，只画一份，从 A 的布局平滑移到 B 的布局
const k = move(SWITCH - 0.2, 0.7);
out += layer(1, M.lerp(340, 1460, k), M.lerp(520, 480, k), character(), M.lerp(1, 0.8, k));
```

判断是否写对：在 `SWITCH - 0.04` 和 `SWITCH + 0.04` 各抽一帧，两帧应几乎一样；再看切换中点那一帧，不应看到两组内容在同一位置半透明重叠。

## 按来处和去处进出

```js
// 线从起点画到终点：pathLength="1" 把总长归一，dashoffset 从 1 走到 0；线头的亮点用 pathPoint 取位置
const LINK = 'M 300 540 C 640 300, 1100 780, 1520 540';
const grow = M.beat(t, 4.2, 0.9, 'easeInOutCubic');
const head = M.pathPoint(LINK, grow);
out += `<path d="${LINK}" pathLength="1" stroke-dasharray="1" stroke-dashoffset="${(1 - grow).toFixed(4)}"
  fill="none" stroke="#7cc4ff" stroke-width="6" stroke-linecap="round"/>`;
if (grow > 0 && grow < 1) out += `<circle cx="${head.x}" cy="${head.y}" r="10" fill="#fff"/>`;

// 菜单从按钮处展开：缩放原点放在按钮上，收起时缩回同一点
const BTN = { x: 1380, y: 120 };
const open = Math.min(enter(6.0, 0.35), leave(8.4, 0.2));
out += `<g transform="translate(${BTN.x} ${BTN.y}) scale(${M.lerp(0.6, 1, open)}) translate(${-BTN.x} ${-BTN.y})"
  opacity="${Math.min(1, open * 1.6).toFixed(3)}">${menu()}</g>`;

// 卡片沿来路飞进来，飞行中略微倾斜，落位时转正，带一点惯性
const ROUTE = 'M -200 900 Q 500 200 960 520';
const fly = move(10.0, 0.8);
const at = M.pathPoint(ROUTE, fly);
out += layer(1, at.x, at.y, card(), 1, -12 * (1 - fly));

// 旧卡被新卡推出画面：两者共用一个进度，新卡的左边贴着旧卡的右边
const push = move(14.0, 0.6);
out += layer(1, M.lerp(0, -1920, push), 0, oldCard());
out += layer(1, M.lerp(1920, 0, push), 0, newCard());

// 一个形状变成另一个：两条闭合路径之间插值，颜色同时过渡
const morph = M.beat(t, 18.0, 0.8, 'easeInOutCubic');
out += `<path d="${M.morphPath(CIRCLE_D, LOGO_D, morph)}" fill="${M.mixHex('#7cc4ff', '#ffb347', morph)}"/>`;
```

Canvas 里画长到一半的线：用 `M.pathPoints(d, 120, 0, grow)` 取点，再依次 `lineTo`。多股线收拢成一个形状：每股先用 `pathPoints` 在自己的曲线上取同样多的点，再在目标形状上取对应的一段点，逐点用 `lerp` 过去。各股错开起步时间，最后一股落位时整个形状才合上。

## 文字换内容

```js
// 旧字先上移淡出，走完一半后新字自下而上进入，同一位置不出现两行半透明的字
function swapText(oldText, newText, at, x, y, draw) {
  const o = M.beat(t, at, 0.18, 'easeInOutCubic');
  const n = M.beat(t, at + 0.1, 0.25, 'easeOutCubic');
  return layer(1 - o, x, y - 18 * o, draw(oldText)) + layer(n, x, y + 18 * (1 - n), draw(newText));
}

// 多个状态依次替换时，逐段调用
const title =
  t < 16.2
    ? swapText('下单', '回复去哪儿了？', 15.65, 960, 234, drawTitle)
    : swapText('回复去哪儿了？', '超时 ≠ 下单失败', 18.1, 960, 234, drawTitle);
```

这里的 `t < 16.2` 只用来挑选「这一段在两个状态之间」，分界点选在两次替换之间的静止期，前后两帧画面相同，不会跳变。

## 颜色、数字与图标

```js
// 状态从「处理中」变成「完成」：边框颜色插值，图标交叉淡化并轻微放大
const done = M.beat(t, 58.4, 0.3, 'easeInOutCubic');
const border = M.mixHex('#304358', '#64f0b2', done);
const icons =
  layer(1 - done, 0, 0, spinnerIcon(), M.lerp(1, 0.9, done)) +
  layer(done, 0, 0, checkIcon(), M.lerp(0.9, 1, done));

// 数字从旧值滚到新值，在旁白读完数字前落定
const value = Math.round(M.lerp(1000, 800, M.beat(t, 20, 0.8, 'easeOutCubic')));
```

## 镜头推近再拉回

```js
// 同一个属性用一条关键帧序列描述，避免多段缓动相加产生折角
const zoom = M.keyframes(t, [
  { at: 0, value: 1 },
  { at: 13.8, value: 1 },
  { at: 14.3, value: 1.11, ease: 'easeInOutCubic' },
  { at: 15.6, value: 1.11 },
  { at: 16.0, value: 1, ease: 'easeInOutCubic' },
]);
```

## 克制的待机微动

```js
// 一屏只留一处，周期 2 秒、幅度 3px；13–16 秒讲解时减弱到 30%
const busy = M.keyframes(t, [
  { at: 0, value: 0 },
  { at: 13, value: 0 },
  { at: 13.3, value: 1, ease: 'easeInOutCubic' },
  { at: 16, value: 1 },
  { at: 16.3, value: 0, ease: 'easeInOutCubic' },
]);
const bob = Math.sin(t * Math.PI) * 3 * (1 - 0.7 * busy);
```

## 片段的首帧与尾帧

宿主转场从切点开始，下一段从第 0 帧起正常播放。上一段如果是代码画面，会越过自己的时长继续求值：`timeSec` 接着增长，`progress` 停在 1；视频、图片和模板画面停在最后一帧。

```js
// 开头：背景先在，主体随转场一起入场，在转场结束前到位
const TRANSITION_IN = 0.5; // 本片段前面那个转场的时长
const subject = enter(0, TRANSITION_IN); // 主体与转场同步进入
const details = enter(TRANSITION_IN, 0.4); // 次要元素在转场结束后跟进

// 结尾：讲解性的动作在最后 0.3 秒前落定；转场期间 t 会超过 total 继续增长
const LAST_MOTION_END = total - 0.3; // 最后一个讲解动作的结束时刻不晚于这里
const wave = Math.sin(t * 2 * Math.PI * 0.8); // 循环动画只依赖 t，转场中自然延续
```

需要让同一个对象跨越两个片段时，让它在上一段尾帧和下一段首帧处于同一位置、同一大小，转场用 `cut` 或短 `fade`，看起来就是一个连续的镜头。
