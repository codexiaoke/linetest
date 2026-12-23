---
name: talking-head
description: 当用户要精剪口播或访谈，处理气口、重说、跳剪、逐词字幕或同步画中画时读。
---

# 口播精剪

## 先剪原声

用 `inspect_media` 传 `assetId` 和 `includeWords: true`，读 `cleanSegments`（`inSec`、`outSec`、`text`）。对照原话复核语气词、重复、长气口和整句重说的筛选结果，保留否定词、限定条件和有情绪的停顿。只有句级时间就不猜句内切点。云端转写须经 `ask_user` 的 `transcribe_consent` 授权。

用 `inspect_work` 核对已上轨部分。按原片入出点把保留段写入 `edit_timeline` 的 `ops`。用 `place_media` 顺接到 `main`，原速视频在工具支持时设 `syncVoice: true`，让原声与逐词字幕进入 `voice`，以原声为主时钟。超过 60ms 的同步段首尾各有 20ms 微淡化，环境噪声明显时加 `enhanceVoice: true`。不支持同步时用 `keepAudio: true` 保留原声。核对回执、词戳和实际轨道，避免双声。

## 跟着话意换镜，原声不断，人物大小窗必须有丝滑变形动画

- 抛出问题或给结论时回到全屏真人。用 `inspect_media` 的 `framesAtSec` 看切点两侧的脸和手势，跳剪处交替用原景和 `zoom: { scale: 1.12, target: "face" }`。
- 讲到新概念时用 `write_scene` 叠在 `overlay`，HTML 返回 `opaqueBackdrop: false`。按留白选头顶胶囊标题、胸下/侧边圆角概念卡或 01→07 逐项点亮的步骤轴，避开脸和字幕。
- **人物从全屏切到小画中画、切到分屏，或从小窗回到全屏时，严禁硬切瞬移**：必须在进场前 `0.55–0.70s`（或收尾 `0.55–0.70s`）用纯函数缓动（`easeOutCubic` / `easeInOutCubic`）连续插值讲者图层的 `left`、`top`、`width`、`height`、`border-radius`、白边与阴影，保证首帧与上一段末帧像素严格衔接；同时让深色底板、纸卡或图解在背景层错拍渐显滑入。
- 解释原理时让全屏讲者丝滑缩进右下角圆形白边或竖向圆角人像窗，主区展示全屏图解。用 `write_scene` 的 HTML 视频引用 `lt-asset://<id>?in=...&out=...`；以原片入点加镜头在保留段内的偏移对口型，跨剪口就分镜。
- 软件实操或案例对比用非对称分屏（16:9 可左 65% 图解/录屏 + 右 35% 讲者，9:16 可上 62% 图解/录屏 + 下 38% 讲者），进出同样用连续缩放位移衔接，操作完成后丝滑放大回全屏真人。

## 人物抠像与文字穿人像后（Portrait Matting）

用 `write_scene` 的 `runtime: "html"`。下面每段都可以直接作为 `renderFrame(ctx)` 返回对象里的 `html` 字符串，把 `speaker` 换成作品登记的素材 ID。声音沿用原声轨。

`lt-asset://<id>?matte=foreground` 返回透明底人像。静态图默认用 MODNet 精抠发丝，视频默认用 PP-HumanSeg 高速抠像。加 `&quality=fast` 或 `&quality=hair` 可指定档位，例如 `?matte=foreground&quality=hair`。首次缺少对应模型时需联网下载，之后可离线使用。用 `preview_canvas` 抽查发丝、手指和快速转头处，留意漏抠与边缘抖动。

底图和前景必须使用同一素材、同一帧参数（同样的 `in`、`out`、`speed`、`loop` 或 `at`）和完全一致的定位、裁切及变换。建议共用 `const timing = { inSec: 2, outSec: 6 }`，分别用 `ctx.asset(id, timing)` 和 `ctx.asset(id, { ...timing, matte: 'foreground' })` 取图。做推拉时变换共同父层，避免人物重影。

### 文字穿人像后（Text Behind Person）

底图上放大字或发光数据卡，再覆盖同帧前景。两张图的 `object-fit`、`object-position`、`transform` 保持一致。让人物挡住少量笔画，关键词仍能读全。

```html
<main style="position:absolute;inset:0;overflow:hidden;container-type:size">
  <img
    src="lt-asset://speaker"
    style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:center;transform:none"
  />
  <strong
    style="position:absolute;inset:0;display:grid;place-items:center;color:white;font:900 20cqw/1 sans-serif;text-shadow:0 0 24px #1642ae"
    >破局</strong
  >
  <img
    src="lt-asset://speaker?matte=foreground"
    style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:center;transform:none"
  />
</main>
```

### 背景压暗与景深虚化

只给虚化底板额外放大 4% 补齐模糊边缘。把缩放写在底板容器的 `transform`，保留清晰前景。

```html
<main style="position:absolute;inset:0;overflow:hidden">
  <div style="position:absolute;inset:0;transform:scale(1.04);filter:blur(10px) brightness(0.65)">
    <img src="lt-asset://speaker" style="width:100%;height:100%;object-fit:cover" />
  </div>
  <img
    src="lt-asset://speaker?matte=foreground"
    style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"
  />
</main>
```

### 虚拟演播室背景替换

用径向氛围光和低对比网格铺满画布，只保留讲者前景。

```html
<main
  style="position:absolute;inset:0;background:radial-gradient(ellipse at 50% 38%,#35618d,#101629 76%)"
>
  <div
    style="position:absolute;inset:0;background:linear-gradient(#ffffff12 1px,transparent 1px),linear-gradient(90deg,#ffffff12 1px,transparent 1px);background-size:56px 56px"
  ></div>
  <img
    src="lt-asset://speaker?matte=foreground"
    style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"
  />
</main>
```

### 无框半身悬浮画中画

放在 `overlay` 时返回 `opaqueBackdrop: false`。选半身构图，用沿人物轮廓的软投影分离层次。下例给出小窗停稳的位置，进出镜按上文做连续插值。

```html
<img
  src="lt-asset://speaker?matte=foreground"
  style="position:absolute;right:3%;bottom:0;width:38%;height:48%;object-fit:contain;object-position:right bottom;filter:drop-shadow(0 8px 16px #0005)"
/>
```

### 人物周围 3D 环绕动画（4 层前后遮挡公转轨道）

当用户需要「发光轨道环、悬浮关键词胶囊、图标或流光粒子围绕人物 360° 立体旋转」时，在原图与前景人像之间、前景人像之上拆成 **4 层深度结构**：

1. **Layer 1（底板）**：原始画面 `<img src="lt-asset://speaker">`（可轻微压暗突出光效）；
2. **Layer 2（人物背后层）**：倾斜椭圆光环的**后半弧**（上半段弧线）+ 当前位于人物背后（`Math.sin(angle) < 0`）的公转胶囊与粒子（略缩小、压暗、加 `1.5–2.5px` 景深模糊）；
3. **Layer 3（前景人像层）**：同帧同几何变换的 `<img src="lt-asset://speaker?matte=foreground">`，稳坐轨道正中心；
4. **Layer 4（人物身前层）**：同一倾斜椭圆光环的**前半弧**（下半段弧线）+ 当前位于人物身前（`Math.sin(angle) >= 0`）的公转胶囊与高光粒子（略放大、高对比清晰、带柔和投影）。

所有角度由 `ctx.progress` 经纯三角函数确定性计算（严禁 CSS 动画）：

```js
// 倾斜 3D 椭圆公转参数（围绕人物胸肩中心 cx, cy）
const rx = width * 0.34;
const ry = height * 0.13;
const tilt = -0.2; // 约 -11.5° 斜角，更有空间纵深
const items = ['⚡ 15× 提速', '✂️ 自动精剪', '🎨 发丝抠像', '🎙️ 神经配音'].map((label, i, arr) => {
  const angle = ctx.progress * Math.PI * 2 * 1.2 + (i * Math.PI * 2) / arr.length;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle); // sin < 0 在人物背后，sin >= 0 在人物胸前
  const depth = (sin + 1) / 2; // 0(最远) -> 1(最近)
  const x = cx + rx * cos;
  const y = cy + ry * sin + rx * cos * tilt;
  const scale = 0.78 + 0.3 * depth;
  const opacity = 0.55 + 0.45 * depth;
  const blur = sin < 0 ? Math.abs(sin) * 2.2 : 0;
  return { label, x, y, sin, scale, opacity, blur };
});
const backItems = items.filter((it) => it.sin < 0); // 渲染在 Layer 2（人像后）
const frontItems = items.filter((it) => it.sin >= 0); // 渲染在 Layer 4（人像前）
```

绘制倾斜 SVG 光环时，将整条椭圆拆成「后半弧 `M left,y A rx,ry 0 0 1 right,y`（放 Layer 2）」与「前半弧 `M right,y A rx,ry 0 0 1 left,y`（放 Layer 4）」，并施加完全一致的 `transform="rotate(-11.5 cx cy)"`，再把几颗沿同轨迹运行的流光亮点同样按 `sin < 0` / `sin >= 0` 分派进 Layer 2 与 Layer 4，即可呈现真实的立体穿绕遮挡。

## 证据、字幕与声音

网页、论文、财报或新闻截图用 `write_scene` 装成微倾斜的纸卡，加软投影。先露出处，读到关键句时用黄色荧光笔逐行扫过，再用局部放大框看数字和单位。翻页配 `paper_flip`，划线配 `marker`，相邻动作只选一个。

竖屏或快节奏知识口播优先用 `{ op: "set_style", visualTheme: { subtitleStyle: "kinetic_bold" } }`，按意群留短句。长访谈或纪录片用 `cinema`。长口播按章节情绪选底乐，用 `set_audio` 开 `ducking: true`。弹卡用 `pop`，切场用 `whoosh`，扫线用 `swoosh`，点击用 `click`，揭晓用 `ding`。音效密度见 `voice-audio` 的 `audio.md`。

用 `preview_canvas` 查切点、口型和最长字幕，再加 `video: true` 听混音小样，检查字头、尾音和底乐闪避。
