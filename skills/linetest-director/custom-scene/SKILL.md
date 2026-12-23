---
name: custom-scene
description: 当需要原创动态画面、实拍混排、可视化、遮罩转场或三维场景时读。
---

# 代码画布

用 `write_scene` 提交 `runtime`、`code` 和可选 JSON `props`。`code` 是无外部导入的单文件 JS/TS 模块，须定义 `export function renderFrame(ctx)`。不要提交裸 `<!DOCTYPE html>` 页面或操作 `document`/`window`。把会改的文案、数据和素材 ID 放在 `props`。

`track: "main"` 省略 `atSec` 时顺接，`"overlay"` 自动避碰分轨。用 `durationSec` 安排时长，需要时加 `transitionIn`。返修用 `inspect_work` 的 `clipIds` 或 `path` 核对当前内容，带原 `clipId` 提交。文件名与候选 ID 由宿主安排。

改已有画面优先传 `edits`，只换要改的几处，不要为了挪一个标签重发整段代码：

```json
{
  "clipId": "<片段 ID>",
  "summary": "周宁家标牌右移，让开账本",
  "edits": [{ "find": "x: 1180, label: '周宁家'", "replace": "x: 1260, label: '周宁家'" }]
}
```

`find` 要和当前源码逐字一致，并且只出现一次，匹配到多处就多带几个字。几处一起改时放在同一个 `edits` 里。不确定当前源码时先用 `inspect_work` 的 `path` 读一遍。整个画面推翻重来时才传 `code`。

## 让形式跟着内容走

- `html` 可做镜头中的浏览器、报纸拼贴、动态字卡和多机位分屏。`renderFrame(ctx)` 返回 `{ html, css }`。现代 HTML5、CSS3 和内联 SVG 可自由组合，包括透视、滤镜、遮罩、混合模式和嵌套规则。透明包装显式返回 `opaqueBackdrop: false`，可用 `elements` 报告前景框。光标与界面反馈见 `ui-replica`。
- `svg` 适合路径、标注、图解和裁切。`renderFrame(ctx)` 返回 SVG 片段字符串或 `{ svg }`，可用 `ctx.icon`。
- `canvas2d` 适合数据曲线、笔触和粒子。用 `setup(env)` 准备数据，`renderFrame(ctx, state)` 用 `ctx.ctx2d` 重绘，可用 `ctx.drawIcon`。
- `three` 适合空间运镜、材质与灯光。在 `setup(env)` 里建场景，用 `renderFrame(ctx, state)` 根据本帧设置物体和相机。可用 TypedArray 构造几何。

## 把原片放进画面

先用 `inspect_media` 看片，选好入出点。HTML 的 `<img>`、`<video>`、SVG 的 `<image href="…"/>` 与 CSS 的 `url()` 可直接引用 `lt-asset://<assetId>`。只用本作品登记的素材。可从 `ctx.mediaSources[assetId]` 读宽高。

`ctx.asset(id, { inSec: 2, outSec: 6, speed: 1, loop: true })` 生成 `lt-asset://` 地址，查询参数是 `in`、`out`、`speed`、`loop`。视频按片段内时间推进，默认到出点停住。定格用 `ctx.asset(id, { atSec: 3 })`，即 `?at=3`，优先于播放区间。宿主把视频映射为逐帧取图的节点，声音另行编排。SVG 字符串里的参数分隔符要转义成 `&amp;`。

`lt-asset://<id>?matte=foreground` 取透明底人像，按原图、大字、同帧同位置前景的顺序叠放即可让字穿到人后。静态图默认精抠，视频默认高速，可加 `&quality=hair` 或 `&quality=fast`。

`lt-asset://<id>?matte=mask` 取不透明灰度 PNG，CSS 的 `mask-image: url("lt-asset://speaker?matte=mask")` 要配 `mask-mode: luminance`，按亮度遮罩。详见 `talking-head`。

例如用 `props.leftId` 和 `props.rightId` 指定两个机位，让同一动作从两个角度同时发生。入点分别对应各自原片的动作起始，横屏左右排，竖屏上下排：

```js
export function renderFrame(ctx) {
  const { leftId, rightId } = ctx.props;
  const a = ctx.asset(leftId, { inSec: 2, outSec: 6 });
  const b = ctx.asset(rightId, { inSec: 5, outSec: 9 });
  const shift = 46 + 8 * ctx.progress;
  const axis = ctx.width > ctx.height ? 'columns' : 'rows';
  return {
    html: `<main><video src="${a}"></video><video src="${b}"></video></main>`,
    css: `main{display:grid;width:100%;height:100%;grid-template:100% / 100%;grid-template-${axis}:${shift}% 1fr}
          main > *{width:100%;height:100%;min-width:0;min-height:0;object-fit:cover}`,
  };
}
```

Canvas 2D 和 Three.js 在异步 `setup` 里用 `await env.assets.loadImage(assetId)` 取图片、`await env.assets.loadTexture(assetId)` 取纹理，模型用 `loadGltf`。同步视频窗交给 HTML/SVG，或用独立视频层与画布叠加。

## 每一帧都能独立重现

根据 `ctx.width`、`ctx.height`、`ctx.progress`、`ctx.timeSec` 和固定种子计算当前帧，跳到任一帧再回来结果应相同。段落切换、状态变化和进出场的流畅写法见 `motion`。

动效用 `ctx.motion` 计算，不要在画面代码里另写 smoothstep、线性插值或关键帧函数。入场和移动用 `spring`，起步快、带惯性落定；一个属性分几段变化用 `interpolate`；颜色用 `mixHex`。四种运行时写法相同，例如 Canvas 2D：

````js
export function renderFrame(ctx) {
  const m = ctx.motion;
  const t = ctx.timeSec;
  const g = ctx.ctx2d;
  // 卡片 1.2 秒开始入场，0.5 秒内落定，轻微回弹
  const card = m.spring(t, 1.2, { preset: 'snappy', durationSec: 0.5 });
  // 小车 3 秒起从左移到中间，不回弹
  const x = m.interpolate(m.spring(t, 3, { preset: 'gentle', durationSec: 0.7 }), [0, 1], [320, 960]);
  // 镜头推近再拉回，写成一条多段曲线
  const zoom = m.interpolate(t, [5, 5.6, 8, 8.6], [1, 1.3, 1.3, 1], {
    ease: ['easeInOutCubic', 'linear', 'easeInOutCubic'],
  });
  g.save();
  g.translate(960, 540);
  g.scale(zoom, zoom);
  g.translate(-960, -540);
  g.globalAlpha = Math.min(1, card);
  g.translate(x, 540 + 40 * (1 - card));
  // ……按当前状态绘制
  g.restore();
}
```宿主禁用 CSS 自动动画与过渡，避免上一帧累积、挂钟、真随机、定时器、网络、外部模块和窗口环境。

按焦点、动线与字幕安排层次。用 `preview_canvas` 看首尾、关键动作和切点，核对实际裁切、字体、遮挡与画面连续性。配色和运镜示例见 `styles.md`，Canvas 2D 与 Three.js 示例见 `recipes.md`。
````
