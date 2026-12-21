# 界面复刻运行时设计（`html` 运行时）

> **2026-12-13**　界面复刻支持按元素取景、列表滚动和界面内排版检查。本文只描述 Linetest 自己的实现。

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

宿主按片段相对时间、点击表和固化的排版数据提供 `ctx.ui`。

| 助手 | 含义 |
| --- | --- |
| `ui.pressed(id)` | 当前时刻 `id` 是否处于点击按下态（点击时刻起约 75 ms） |
| `ui.clickedAt(id)` | `id` 最近一次点击时刻（≤ 当前时间），没有则 `undefined` |
| `ui.since(id)` | 距最近一次点击已过去的秒数，没有点击则 `-1`；用于"界面在几帧内响应" |
| `ui.clicks` | 全部点击事件表 `[{ at, target? , x, y }]`（只读） |

每帧调用一次 `ui.scrollTo(containerId, targetId, { at, duration, align? })`。两个 ID 都指向 `data-lt-id`。给外层容器固定高度，用唯一一个普通块元素包住列表全部内容。宿主裁切容器并向上移动内容层。返回值是当前向上滚过的容器局部 CSS 像素，供进度等附属效果使用，勿再手动移动列表，也不要据此改变被测布局。

`at` 和 `duration` 是片段内起点秒数和持续秒数。时长为 0 时立即到位。目标可按 `start`、`center`（默认）或 `end` 对齐，终点限制在可滚动范围。偏移按 `smooth` 缓动，量化到 1/64 CSS 像素。每个容器每帧只指定一个目标，点击安排在滚动结束之后。容器有二维缩放时，先在容器内计算滚动距离，再换算到镜头坐标。列表的裁切口固定，内部各行的裁切框随内容移动，宿主按当前帧重新判断可见范围。

```js
export function renderFrame({ ui }) {
  ui.scrollTo('list', 'save', { at: 0.5, duration: 1 });
  return {
    html: '<main data-lt-id="list"><div><div style="height:420px">项目设置</div><button data-lt-id="save">保存</button><div style="height:160px"></div></div></main>',
    css: 'main{width:640px;height:240px;margin:300px auto;background:white}button{width:160px;height:60px}',
    camera: { target: 'list', padding: 0.1 },
  };
}

export function pointerPath() {
  return [{ at: 1.5, x: 0.5, y: 0.5 }, { at: 2, target: 'save', click: true }];
}
```

示例中的 `margin:300px auto` 留在内容层内。镜头对准列表时，1920×1080 的目标中心为 (960, 540)，1080×1920 为 (540, 960)。内容层使用 `display:flow-root` 阻止外边距折叠。旧画面若曾因首个子元素的上外边距带动镜头层，重新渲染后位置会改变，手工补过偏移的画面需复查。

### 2.2 点击四步模型

每次点击固定拆成：光标移动并落到目标中心 → 目标显示按下态约 75 ms → 松开 → 作者用 `ui.since(id)` 在若干帧内切换界面状态。宿主对按下态的目标自动加一层不含缩放、不含 3D 的按下样式（略暗加内阴影），作者可用 `data-lt-press="none"` 关闭。不点击状态不会变化的元素。

### 2.3 光标定位：CSS 锚点定位

- 带 `data-lt-id="x"` 的元素由宿主在作用域样式里注入 `anchor-name: --lt-x`。测量树和正式合成共用这些静态声明，作者可用 `anchor(--lt-x right, 100px)` 定位。按压、高亮与光标只参与正式合成。
- `{ at, target }` 按片段内的秒数定位。抵达时，光标或触点落在该元素中心。此后即使按钮随页面推走、列表滚动或镜头变化，已抵达的屏幕位置也保持固定。没有下一步时就停在那里。
- 前往下一步时，按目的步的 `ease` 在固定起点和**当前帧**的目的地间插值。目标步用 CSS `anchor(--lt-id center, 起点)`，元素尚未出现时留在起点。坐标步仍按片段宽高换算。需要停留一段时间再移动时，可在停留结束时补一个同位置的坐标步。
- 直接跳到点击之后也能还原现场。宿主单独测量最近目标航点在 `at` 时的布局，用当时的滚动和镜头算出屏幕点，再换算回当前镜头的局部坐标。光标不依赖之前播放过哪些帧。
- 点击波纹由宿主画在光标处，进度沿用 `samplePointerPath` 的 `clickRipple`。
- 开启运动模糊时，导出保留中心帧的光标和波纹，背景快门采样不画光标。HTML 已变更但离屏窗口重复送来上一张位图时，宿主继续等新图。若仅画外内容变化，等待超时后回读当前表面。

### 2.4 局部强调（两种固定形式）

- `glow`：贴合目标元素的发光圆角框（`outline` + `box-shadow`，随目标自身圆角），淡入淡出；
- `sweep`：从左往右刷过的底色块（目标元素背景的线性渐变按进度推进）。

由宿主把 `highlights` 转成作用域样式规则，自然贴合元素，无需测量元素框。

### 2.5 镜头

镜头可用归一化中心 `{ x, y, zoom }`（`zoom ≥ 1`），也可用 `{ target, zoom?, padding? }` 对准带 `data-lt-id` 的元素。目标镜头以滚动后的元素盒子中心为焦点。省略 `zoom` 时，倍率取 `(1 - 2 * padding) * min(界面宽 / 元素宽, 界面高 / 元素高)`。单边留白比例默认 0.1，限制在 0 到 0.49。显式倍率优先，目标镜头的倍率限制在 1 到 3 倍。目标缺失、隐藏或完全被裁去时回到全景，并提示 `camera_target`。

两种镜头都接受可选的 `tilt: { pitch?, yaw?, roll? }`。三个角分别绕 X、Y、Z 轴旋转，单位为度。缺省或非有限值按 0 处理，超出范围时夹到 ±30°。镜头先对准焦点，再绕画面中心依次做偏航、俯仰和横滚，透视距离固定为画面长边的 1.25 倍。目标缺失或测量失败而回退全景时同时取消倾斜。

```js
const camera = { target: 'save', zoom: 3, tilt: { pitch: -3, yaw: -5, roll: -2 } };
```

坐标镜头也可以直接用 `ctx.motion.cameraSequence` 的返回值。关键帧把 `pitch`、`yaw`、`roll` 与 `zoom` 并列，省略的轴沿用前一个值，按目的帧的缓动曲线插值。回到正视时显式把对应角度写为 0。

```js
const camera = ctx.motion.cameraSequence(ctx.timeSec, [
  { at: 0 },
  { at: 1, x: 0.4, zoom: 3, pitch: -3, yaw: -5, roll: -2 },
  { at: 2, zoom: 1, pitch: 0, yaw: 0, roll: 0 },
]);
```

- 缩放量化到 0.05%，再将平移量化到 1/16 输出像素。无倾斜时保持原有二维 `translate + scale` 标记。
- 有倾斜时镜头层用 CSS `zoom` 放大，固定局部排版宽高，变换原点、位移和透视距离均除以倍率。这样 Chromium 会按推近后的尺寸栅格化文字。测量树始终保持原始尺寸和正视角，滚动、高亮、光标锚点在同一平面上合成。光标抵达后用到达帧投影与当前帧逆投影保持屏幕位置。
- `preview_canvas` 读取作者元素自身的计算样式。同一个 `transform` 含透视或绕 X/Y 轴的旋转分量，且平面任一轴的放大倍数超过 1.05 时，每帧至多返回一条 `blurry_3d_scale` 建议。纯二维放大、单独旋转和宿主倾斜镜头均不触发。建议不阻断导出。

### 2.6 与参考截图对照

用 `preview_canvas` 对照已登记的图片。下面的请求检查作品第 2.5 秒，窗口从画布左侧 25%、顶部 10% 处开始，宽 50%、高 80%。

```json
{
  "atSec": [2.5],
  "compareWith": { "assetId": "screenshot", "region": [0.25, 0.1, 0.5, 0.8], "ignoreCamera": true }
}
```

左上是作品帧，右上是缩放到指定窗口的截图，下排只展示窗口内两者各占 50% 的叠加图。省略 `region` 时按整帧对照，截图等比居中留边。`ignoreCamera` 默认关闭。启用后仅本次抽帧忽略 HTML 返回的坐标镜头和目标镜头，保留页面内部滚动、作者 CSS 变换与时间轴合成。对照全景时，窗口坐标也应按全景填写。

## 3. 渲染接入

- `evalFrame` 对 `html` 运行时求值后，把净化后的 HTML 包进 `<foreignObject>`（尺寸等于片段框），内层是 XHTML 根节点：`contain: strict`、`overflow: hidden`，作为 `position: fixed` 与锚点的包含块。
- 作用域样式统一包进 `@scope ([data-lt-scene="<clipId>"])`，宿主再追加强制规则：全部元素 `transition: none; animation: none; caret-color: transparent`。
- 预览与导出沿用现有 SVG 合成与截图通路；`html` 运行时不走 Canvas 直出快速通道。
- 导出截图前等待 `document.fonts.ready`，确保排版一致。

### 几何准备与排版提醒

工作台在目标镜头、滚动、字幕检查或已抵达的目标航点需要测量时，按片段 ID、候选 ID 和帧号请求几何。航点和当前帧分别缓存，只有航点需要测量时复用其布局，返回的 `arrivalNodes` 与当前帧的 `nodes` 分开。主进程核验候选属于当前投影片段，从当前作品或已核验的试看暂存快照取源码，在离屏页挂载去掉镜头和光标的净化界面，等待图片解码及 `document.fonts.ready`。按编译源码、视口、画幅、净化布局和滚动目标缓存，最多 256 项，切换作品清空。A/B 两窗按片段、候选、视口和布局摘要分开缓存。预加载桥核对主进程返回的 SHA-256，摘要不符时丢弃。预览、试看、抽帧与两条导出链路使用同样的固化数据。`evalFrame` 只按帧读几何，不访问 DOM。离屏测量失败或超时时，预览回退全景并提示 `layout_unavailable`。导出需要几何时会报错，避免悄悄改变取景。

同一候选的新预览取代旧请求。试跑和工作台专用测量页最多保留 16 个在途布局（含正在测量的一个），等候共享结果、排队和测量合计限时 3 秒。首个请求取消时，仍有效的等待者会用自己的离屏页重试。排版诊断和测量标记不参与 SVG 命名空间哈希，带时间的提醒不影响静帧复用。

提案试跑与 `preview` 抽帧也检查普通镜头。比较文字容器的滚动尺寸与可见尺寸，检查关键元素在当前镜头下是否出画，并检测光标目标中心是否被其他元素挡住。显式使用 `white-space:nowrap;overflow:hidden;text-overflow:ellipsis` 的单行横向省略不报截字，高度不足照报。光标遮挡按视觉层次判断，忽略透明空层和不可见层，`pointer-events:none` 不会让不透明遮罩漏检。滚动列表检查初始和到位后的遮挡。逐轴检查溢出，可见轴忽略不超过 2 个 CSS 像素的偏差，较大的可见溢出用 `text_overflow` 建议核对。裁切轴保留任何正偏差并报 `text_truncated`。离屏测量只传几何、透明度、元素层级、输入变更摘要和文字定位信息，不传正文。求值时从同帧净化稿提取最多 16 个字帮助定位。问题带片段内秒数及元素 ID，分别进入提案 `diagnostics` 与抽帧 `issues`，不阻断提卡。刻意裁切、推近和半透明叠层需要结合抽帧判断。

### 逐帧排版检查

`preview_canvas` 的单帧和逐帧检查共用以下规则。

- `text_overlap` 比较经过祖先裁切、滚动和镜头投影后的文字行框。倾斜时先在共同平面求两行的交集，再把两行及交集分别投影成四边形，裁到画幅内计算面积。字色与各层透明度相乘后，两段都高于 0.15，且交集超过较小可见行框面积的 20% 才报。跳过同一文字节点的换行和父子包含。优先返回文字自身的 `data-lt-id`，没有时用最近的标记或选择器加元素序号路径区分同名节点。
- `text_occluded` 在文字中线采五点，可能与 SVG 相交时加测上、下两排。按实际命中栈识别填色几何和描边，排除整张透明 SVG 的空白区。小粒子、渐变填充和采样点之间的细线可能漏检。
- `pointer_offscreen` 检查宿主绘制的箭头尖端或触点中心。复用到达帧的固定位置、当前目标锚点、缺席回退与插值进度，再投影到当前镜头。作者手画的光效没有光标语义。
- 单帧保留普通出画提醒。逐帧只对光标目标、最近 1.5 秒内的点击或输入对象、相邻帧位置或尺寸发生变化的标记节点报 `outside_safe_area`。输入通过输入框、文本域或可编辑节点的内容摘要变化识别。区间起点前存在输入控件时，会往前回看 1.5 秒，不返回区间外的问题。HTML 节点以定位容器中的盒子与自身变换判断移动，忽略整页推拉。没有 `data-lt-id` 的普通容器不跟踪出画，仍检查文字叠印和遮挡。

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
- 当 ACP 通道不支持图片或内置模型没有看图标注时，`inspect_asset` 和 `preview` 返回文本说明和可用的文件名、尺寸、构图框、分析摘要或排版问题。导演应照实转告用户，请在「设置 → AI 导演」换一个支持看图的模型，或用文字描述界面。自定义接口以“支持看图”勾选为准。宿主不做 OCR。

## 4. 无限制纯帧渲染与内嵌真实素材（`lt-asset://`）

成片预览挂载于无脚本的隔离 `iframe`（普通帧 `sandbox=""`，内置字体帧仅放行同源，详见 ADR-0008），离屏导出挂载于受严格 CSP 约束的独立隐藏光栅化窗口，因此 `html` 运行时**不对 HTML/SVG 标签、属性或现代 CSS 施加白名单剥离**，仅围绕「纯帧画布结果一致」执行以下最小封装（详见 [ADR-0008](../architecture/adr/0008-unrestricted-canvas-and-inline-media.md)）：

- **无损 XHTML 语法规范化**：保留全部 HTML5 与内联 SVG 标签、属性及现代 CSS（含 CSS 嵌套、`@` 规则、3D `perspective` / `rotate3d` 透视变换、滤镜、混合模式与 `opacity: 0` 入场态），仅移除无意义的 `<script>` 块、自动闭合 void 标签与未闭合节点并解码 HTML 命名实体，确保 `<foreignObject>` 在 HTML5 文档与 SVG XML 光栅化下均严格合法。
- **确定性作用域隔离**：作者样式包入 `@scope ([data-lt-scene="<clipId>"])`，宿主外层强制注入 `transition: none !important; animation: none !important; caret-color: transparent !important`，确保每一帧画面完全由 `frameIndex` / `timeSec` 决定。
- **直嵌作品图片与视频帧（`lt-asset://`）**：
  - 在 `<img src="lt-asset://<assetId>">`、`<video src="lt-asset://<assetId>?in=2.5&speed=1">`（`<video>` 自动映射为帧精确图像节点，支持相同的 `object-fit`、圆角与阴影样式）、SVG `<image href="lt-asset://<assetId>"/>` 或 CSS `url("lt-asset://<assetId>")` 中直接引用作品已登记视觉素材；也可调用 `ctx.asset(assetId, { atSec?, inSec?, outSec?, speed?, loop? })` 生成地址，并通过 `ctx.mediaSources[assetId]` 读取素材宽高与时长。
  - 视频引用默认从 `in`（缺省 `0` 秒）起随片段 `timeSec * speed` 推进，或由 `at` 显式指定源视频秒数；`evalFrame` 换算出精确 `sourceFrame` 后，预览与导出共用 `MediaFrameImages` 注入当前帧位图。
- **透明叠层（`opaqueBackdrop: false`）**：`renderFrame` 显式返回 `opaqueBackdrop: false` 时，宿主外壳不铺设底色，配合 `elements` 或 `measureElements(ctx)` 上报前景内容盒参与构图避让与字幕净空检测，显式空数组 `elements: []` 声明本帧无前景以隐藏透明叠层，完整支持 ProRes 4444 透明通道导出。

## 5. 点击音效

接受修改卡时，宿主按 `pointerPath` 的点击事件表在音效轨上同卡附带点击音效片段（可关闭），与画面一起审核、一起撤销。

## 6. 暂不做（后续）

- 多语言时间扭曲；
- 节奏与衔接体检、计入镜头缩放的可读性检查（见借鉴笔记 §2.1、§2.2）。
