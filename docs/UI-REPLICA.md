# 界面复刻运行时设计（`html` 运行时）

> **状态：已落地（2026-12-13）**：内核、桌面端修改卡与点击音效、导演技能 `ui-replica` 均已合入并通过本地全量门禁；第 6 节为后续项。 思路来源见 [外部项目借鉴笔记：onetake](REFERENCE-ONETAKE.md) 第 1 节；本文是 Linetest 自己的实现设计，不复制 onetake 任何代码、文案或数值。

## 1. 目标

用户给出软件或网页截图（或口述界面），导演用 HTML/CSS 复刻界面，光标移动、点击、界面响应、高亮与推近全部由时间算出，代替录屏演示交互。成片要求：

- 推近 3 倍以上文字仍清晰（矢量排版，不是位图放大）；
- 帧确定：同一作品在预览、试看、抽帧与导出中逐帧一致，不受网速、挂钟与浏览器动画影响；
- 界面文案是数据（`props`），改字不用重做；
- 和现有画面一样经修改卡审核才生效。

## 2. 模块形态

新增 `CustomSceneRuntime` 取值 `'html'`，与 `svg` / `canvas2d` / `three` 并列，复用同一词法沙箱编译（禁挂钟、随机数、网络、全局对象）。模块导出：

```js
/** 必需：纯函数，按时间返回这一帧的界面。 */
export function renderFrame(ctx) {
  return {
    html: '<div class="win">…<button data-lt-id="save">保存</button>…</div>',
    css: '.win { display:flex; … }',          // 可选，作用域样式表
    camera: { x: 0.5, y: 0.5, zoom: 1 },       // 可选，归一化镜头
    highlights: [{ target: 'save', kind: 'glow', from: 1.2, to: 2.4 }], // 可选
    elements: [/* 可选，同 svg 运行时的 CustomSceneElementBox */],
  };
}

/** 可选：整段交互脚本（与时间无关，只依赖 props / 尺寸 / 时长），供光标绘制与点击音效排布。 */
export function pointerPath(ctx) {
  return [
    { at: 0.4, x: 0.8, y: 0.9 },                 // 归一化坐标
    { at: 1.2, target: 'save', click: true },    // 落到元素中心并点击
  ];
}
```

`renderFrame` 也可直接返回 HTML 字符串（等价于 `{ html }`）。

### 2.1 `ctx.ui` 交互状态助手

宿主在 `ctx` 上注入 `ui`（由 `pointerPath` 的结果固化，纯函数）：

| 助手 | 含义 |
| --- | --- |
| `ui.pressed(id)` | 当前时刻 `id` 是否处于点击按下态（点击时刻起约 75 ms） |
| `ui.clickedAt(id)` | `id` 最近一次点击时刻（≤ 当前时间），没有则 `undefined` |
| `ui.since(id)` | 距最近一次点击已过去的秒数，没有点击则 `-1`；用于"界面在几帧内响应" |
| `ui.clicks` | 全部点击事件表 `[{ at, target? , x, y }]`（只读） |

### 2.2 点击四步模型

每次点击固定拆成：光标移动并落到目标中心 → 目标显示按下态约 75 ms → 松开 → 作者用 `ui.since(id)` 在若干帧内切换界面状态。宿主对按下态的目标自动加一层不含缩放、不含 3D 的按下样式（略暗加内阴影），作者可用 `data-lt-press="none"` 关闭。不点击状态不会变化的元素。

### 2.3 光标定位：CSS 锚点定位

- 带 `data-lt-id="x"` 的元素由宿主在作用域样式里注入 `anchor-name: --lt-x`。
- 宿主把光标元素追加在界面根节点末尾，`left` / `top` 用 `calc(anchor(--lt-a center) * (1 - p) + anchor(--lt-b center) * p)` 在两步之间插值（`p` 为缓动后的进度，坐标步直接写像素长度），`anchor()` 带上一步坐标作为回退值，目标暂时不存在时不跳变。
- 浏览器排版直接解出目标中心，宿主无需测量 DOM；预览与导出同为 Chromium，结果一致。
- 点击波纹由宿主画在光标处，进度沿用 `samplePointerPath` 的 `clickRipple`。

### 2.4 局部强调（两种固定形式）

- `glow`：贴合目标元素的发光圆角框（`outline` + `box-shadow`，随目标自身圆角），淡入淡出；
- `sweep`：从左往右刷过的底色块（目标元素背景的线性渐变按进度推进）。

由宿主把 `highlights` 转成作用域样式规则，自然贴合元素，无需测量元素框。

### 2.5 镜头

`camera` 为归一化中心与缩放（`zoom ≥ 1`），宿主在界面根节点外包一层二维 `translate + scale` 实现。清晰度规则由宿主强制：

- 平移量化到 1/16 设备像素，缩放量化到 0.05%；
- 只允许二维变换，不做任何 3D 倾斜；
- 镜头层与界面内全部元素禁用 `will-change`（宿主强制 `will-change: auto`，净化器剥离作者声明）。实测复用节点连续推近时，`will-change: transform` 会让文字按旧缩放栅格化，清晰度降到约 11%。

镜头运动的缓动由作者用 `ctx.motion` 计算；"读字时段镜头静止"写进导演技能，并在后续可读性检查中提示。

## 3. 渲染接入

- `evalFrame` 对 `html` 运行时求值后，把净化后的 HTML 包进 `<foreignObject>`（尺寸等于片段框），内层是 XHTML 根节点：`contain: strict`、`overflow: hidden`，作为 `position: fixed` 与锚点的包含块。
- 作用域样式统一包进 `@scope ([data-lt-scene="<clipId>"])`，宿主再追加强制规则：全部元素 `transition: none; animation: none; caret-color: transparent`。
- 预览与导出沿用现有 SVG 合成与截图通路；`html` 运行时不走 Canvas 直出快速通道。
- 导出截图前等待 `document.fonts.ready`，确保排版一致。

### 3.1 技术验证结论（2026-12-13，Electron 45.6.1 / Chromium 156，macOS arm64）

- 普通二维 `scale(3)` 推近与直接用 3 倍字号排版清晰度一致（逐行对齐后像素相同）；
- CSS 锚点插值、目标隐藏时回退值、3 倍镜头包裹与 flex 换位下光标定位误差均为 0 px；
- `@scope` 隔离同页两个画面根节点；强制禁用过渡后切换首帧即终态；
- 同一帧乱序重复渲染 PNG 逐字节一致；
- 1080p 界面帧挂载并截图平均约 7–12 ms，与同复杂度纯 SVG 帧相当；
- 系统字体首帧即就绪；动态加载字体首帧会有差异，因此继续禁止作者 `@font-face`。

未验证：Windows、4K、其他设备像素比与跨机器字体一致性。

### 3.2 真实模型验收（2026-12-13）

导演通道为 Codex `gpt-6.3-astra`，素材为一张 2000×1301 的应用截图，请求为"点进输入框、打字、点发送、出现新消息，推近后拉回"。

- 首轮：`inspect_asset` 不返回图片，导演用 3 张临时卡试图看图失败，最终靠智能体自带的看图工具完成；输入框焦点比按下态早一帧。随后修复图片原图返回与图片片段抽帧占位，并把技能中的反应时间改到按下结束之后。
- 复验：导演只用 Linetest 工具，`inspect_asset` 返回原图与 `imageSize`，0 张临时卡，20 次工具调用中 3 次参数错误（均自行恢复），约 222 秒出正式卡；三栏布局、文案与配色与原图一致，2.2 倍推近停稳时文字清楚，两次点击的按下、松开、反应顺序正确，点击音效起音与脚本时刻一致，240 帧净化诊断为空。
- 仍需注意：不支持看图的模型（如当前内置 DeepSeek）只会收到图片省略提示，无法照截图复刻。

## 4. 净化规则

HTML 会注入工作台窗口，窗口带 `preload` 桥，净化是硬性安全边界，不是可选限制：

- **硬性剥离**：`script`、`iframe`、`object`、`embed`、`link`、`meta`、`base`、`form`、事件属性 `on*`、`javascript:` 等可执行协议、一切外部资源引用（`src` / `href` / CSS `url()` 只允许页内 `#id` 与 `data:image/(png|jpeg|webp|svg+xml)` 内嵌位图）、`@import`、`@font-face`、`@keyframes`、`transition`、`animation`；内联 `<svg>` 子树复用 `sanitizeCustomSceneSvg`。
- **采用白名单**：标签与属性按白名单保留（通用排版、列表、表格、表单控件只读外观、`img`、`svg`），由字符串分词器实现，不依赖 DOM，主进程也能调用。
- **清晰度提醒（不剥离，返回诊断）**：`rotateX` / `rotateY` / `rotate3d` / `perspective` / `matrix3d` 等 3D 变换、用 `opacity: 0` 隐藏元素、`<canvas>` 叠在文字下方。诊断随修改卡回给导演。

## 5. 点击音效

接受修改卡时，宿主按 `pointerPath` 的点击事件表在音效轨上同卡附带点击音效片段（可关闭），与画面一起审核、一起撤销。

## 6. 暂不做（后续）

- 由宿主测量 DOM 得到元素框：镜头按目标元素自动对准、`layout-inspector` 读取界面内部元素；
- 界面内滚动区域助手、多语言时间扭曲、导出运动模糊；
- 节奏与衔接体检、计入镜头缩放的可读性检查（见借鉴笔记 §2.1、§2.2）。
