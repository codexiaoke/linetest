# 流畅动画的写法

下面的片段以 SVG 运行时为例，返回字符串拼接的 `<g>`。HTML 运行时把 `transform` 和 `opacity` 写进 `style` 即可，思路相同。示例里的秒数都是片段内时间，按实际词戳替换。

## 通用工具

```js
const M = ctx.motion;
const t = ctx.timeSec;
const total = (ctx.totalFrames * ctx.fps.denominator) / ctx.fps.numerator;

// 入场进度 0→1
const enter = (at, dur = 0.4, ease = 'easeOutCubic') => M.beat(t, at, dur, ease);
// 退场进度 1→0
const leave = (at, dur = 0.3) => 1 - M.beat(t, at, dur, 'easeInOutCubic');
// 完整生命周期：入场、停留、退场，返回当前透明度
const life = (inAt, outAt, inDur = 0.4, outDur = 0.3) =>
  Math.min(enter(inAt, inDur), leave(outAt, outDur));

// 透明度为 0 时整组不画，可见时才输出
const layer = (opacity, x, y, body, scale = 1) =>
  opacity <= 0.001
    ? ''
    : `<g opacity="${opacity.toFixed(3)}" transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${scale.toFixed(4)})">${body}</g>`;
```

## 段落交叠，替代 if/else 硬切

```js
// 第二段从 12.2 秒开始。A 在 12.0–12.3 秒退场，B 在 12.2–12.7 秒入场，两段交叠渲染
const SWITCH = 12.2;
const a = leave(SWITCH - 0.2, 0.3);
const b = enter(SWITCH, 0.5);

let out = '';
out += layer(a, -60 * (1 - a), 0, sectionA()); // A 向左退出
out += layer(b, 60 * (1 - b), 0, sectionB()); // B 从右进入

// 两段共有的角色放在分支外，只画一份，从 A 的布局平滑移到 B 的布局
const k = M.beat(t, SWITCH - 0.2, 0.7, 'easeInOutCubic');
out += layer(1, M.lerp(340, 1460, k), M.lerp(520, 480, k), character(), M.lerp(1, 0.8, k));
```

判断交叠是否写对：在 `SWITCH - 0.04` 和 `SWITCH + 0.04` 各抽一帧，两帧应几乎一样。

## 文字换内容

```js
// 旧字上移淡出，新字自下而上进入，用于标题、状态说明
function swapText(oldText, newText, at, x, y, draw) {
  const p = M.beat(t, at, 0.28, 'easeInOutCubic');
  return layer(1 - p, x, y - 18 * p, draw(oldText)) + layer(p, x, y + 18 * (1 - p), draw(newText));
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

宿主的转场发生在上一段的最后几帧，下一段在转场期间显示它的首帧。

```js
// 首帧完整：背景、标题区和主体从第 0 帧就在，转场推进来的是一张完整画面
const TRANSITION_IN = 0.5; // 本片段前面那个转场的时长
const subject = 1; // 主体不做入场，或与上一段尾帧位置一致
const details = enter(TRANSITION_IN + 0.1); // 次要元素等转场结束后再入场

// 尾帧停稳：给下一个转场留出时间，最后这段不再开始新动作
const TRANSITION_OUT = 0.6; // 本片段后面那个转场的时长
const settled = t >= total - TRANSITION_OUT; // 这段时间里的画面应已落定
```

需要让同一个对象跨越两个片段时，让它在上一段尾帧和下一段首帧处于同一位置、同一大小，转场用 `cut` 或短 `fade`，看起来就是一个连续的镜头。
