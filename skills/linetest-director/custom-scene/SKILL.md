---
name: custom-scene
description: 自定义画面：用 HTML、Canvas 2D、Three.js 或 SVG 写高质感确定性动态画面（白板纸卡、浅景深文档、拟真屏幕、撞色 MG、高密度关系网、3D 舞台）。需要写自定义画面或打破模板味时读。
---

# 自定义画面

先看 `styles.md`（`read_skill`，`name: custom-scene`，`file: styles.md`）里的 6 套高质感视觉风格与 7 种镜头语法，再决定用哪种运行时。**拒绝把科普做成「黑底 + 发光圆圈 + 匀速淡入」的静态 PPT。**

## 提交与返修

- 新画面：`propose_custom_scene` 提交 `summary`、`label`、纯文件名 `fileName`（仅安全字符加 `.ts`/`.tsx`，如 `scene-01-hook.ts`，**勿含 `scenes/` 目录前缀**）、`runtime`、`code` 和纯 JSON `props`（自定义画面的 `props` **不支持作品变量 `{{var}}` 引用**，请直接传字面值或在源码中定义常量）。新镜头填目标轨 `trackId`、`startTick`、`durationTicks`；替换已有镜头传 `clipId`，会新建一个候选，旧的保留。
- **按幕拆片段（禁止全片塞进单个巨型文件）**：一条 45–90 秒视频应拆成 **4–7 个独立主画轨片段**（每幕 6–15 秒），这样时间轴里每幕独立可控、易返修、且能按幕混用 `html` / `canvas2d` / `three`。不要把整条片子硬揉进一个超长 `canvas2d` 文件。
- 返修时复用刚提交的源码，缺少源码才用 `inspect_clip`（`includeSource: true`）读取。已接受的画面用原 `clipId` 加新候选，省略 `supersedesCardId`。`refresh_templates` 仅用于旧版内置模板。
- 文字溢出时按诊断的选择器、文案、方向和像素差定位。先给文本留足行高与换行空间，连续出错就简化嵌套布局。溢出可见时先抽帧确认是否遮挡，不提交空白探针。标题和关键数字避免末尾孤字。
- 宿主会编译校验，并放进 `scenes/.staging/` 暂存，在待审卡里试看。
- 只是想把已有画面换成内置模板时，直接用 `propose_scene`（`kind: template`，传 `clipId`），不要先读源码再重写。

## 四种运行时怎么选

- **`html`（绝大多数叙事、界面、档案、纸卡、对比幕的绝对首选）**：适合实体白板图钉纸卡、微距浅景深文档/荧光笔高亮、拟真手机短信/银行弹窗/App 界面、杂志级中文排版、双栏让位对比、以及软件界面演示。导出 `renderFrame(ctx)` 返回 `{ html, css, camera, highlights }`，可选 `pointerPath(ctx)`。
  - 原生支持精细中文排版、CSS 多层实体阴影、圆角、倾斜 `rotate()`、浅景深 `filter: blur()`、`linear-gradient`、`camera: ctx.motion.cameraSequence(...)` 推拉摇移（坐标镜头无需布局重测，预览满帧流畅），以及 `pointerPath` 拟真鼠标框选。
  - **严禁用 `canvas2d` 徒手画简笔画银行卡/手机/信封/文档去替代 `html` 的高质感界面与排版。**
  - 严格复刻软件交互操作、滚动和点击细节时，再读 `ui-replica` 技能。
- **`canvas2d`（专攻数据图谱与动态轨迹）**：只用于高密度节点/关系网裂变（如 70+ 账户资金流向）、多曲线数据动态演进、粒子与连续空间线索墙。可选 `setup(env)` 固定数据，导出 `renderFrame(ctx, state)`，逐帧使用 `ctx.ctx2d` 和 `ctx.clear()` 重画。
- **`three`**：适合真实光照材质、等距 2.5D/3D 空间架构与自由环绕运镜。用 `env.THREE`、`env.addons` 和 `env.createComposer` 在 `setup(env)` 初始化，在 `renderFrame(ctx, state)` 以绝对帧求出镜头与物件状态。
- **`svg`**：仅用于轻量矢量线条、几何图解和简洁 HUD。导出 `evalFrame(ctx)` 返回 SVG 片段或 `{ svg, elements }`。

## 运镜、物理动效与反 PPT 规范

`ctx.motion.cameraSequence(timeSec, keyframes)` 同步返回 `{ x, y, zoom }`，直接赋给 `camera`，不要调用 `.then()`。HTML 中文大字优先用自然高度和充足行高，避免固定框与文字等高。

- **用物理动效替代匀速淡入**：
  - `ctx.motion.cameraSequence(timeSec, keyframes)`：按时间点做镜头推拉与摇移。**四条镜头铁律：① 一次干脆滑移直接精准落死在目标绝对中心，讲解停顿期间 `x / y` 必须绝对锁死不动（严禁先歪着停下、再慢慢挪一点点居中）；② 无限画布大世界（如 `8400×3600`）务必先把坐标归一化为 `worldX / WORLD_W`、`worldY / WORLD_H` 传入 `cameraSequence`，返回值再乘回世界坐标（因为内置 `cameraSequence` 会将 `x / y` 钳位在 `[0, 1]`）；③ 无限画布相邻区域中心间距必须留足（水平 ≥ `2400px`、垂直 ≥ `1400px`，以 `1920×1080` 为基准），确保任何停靠或拉远帧的画面边缘绝不露出一半残字或半截隔壁卡片；④ 平述时静止或仅做原地 1.00→1.02 居中呼吸缩放。**
  - `ctx.motion.springPop(timeSec, startSec, opts?)`：卡片弹入、贴纸落位用带过冲的弹性出场。**禁止半透明剧透鬼影：未到出场时刻的结论、答案、金句必须严格保持 `opacity = 0`（完全不可见），绝不写 `0.25 + 0.75 * pop` 让还没讲到的字提前发灰露出来。**
  - `ctx.motion.spotlightDim(timeSec, startSec, endSec, opts?)`：揪出重点或异常时，把无关元素压暗到 `0.16–0.22`，让单帧永远只有一个视觉焦点。
  - `ctx.motion.stagger(index, timeSec, startSec, stepSec, durationSec, ease?)`：列表、气泡、多张卡片按 0.12–0.22 秒错峰弹入。
- **双向动势接力（告别生硬硬切与空屏定格）**：相邻镜头转场会在切点前预显下一镜的 `t = 0` 画面。必须做到三点：① **来镜首帧即成画**：每一幕在 `t = 0` 时主载体（纸卡/手机/账单/主标题）必须已经完全可见（`opacity: 1`，绝不是空纸！后半拍结论保持 `opacity: 0` 不剧透），并在 `t = 0 → 0.35s` 做与转场同方向的轻盈余势落稳；② **去镜末 `0.40s` 主动离场**：用 `const dur = ctx.totalFrames / ctx.fps` 算出幕尾，在最后 `0.40s` 让主体顺着即将发生的转场方向做预动（接 `whip_pan('left')` 向左轻移、接 `zoom_through` 顺势微推进 `scale(1→1.07)`、接 `blur_dissolve` 轻浮柔和），绝不干僵冻住等切镜；③ **相邻幕必须挂转场**：全部幕写完后通过 `propose_timeline_edit` 批量 `add_transition` 挂上 `whip_pan`、`zoom_through` 或 `blur_dissolve`（`0.37–0.47s`），并配切点前 `0.15s` 的 `whoosh`/`paper_flip` 垫音。
- **真无限画布边界**：只有单个章节确实要表达“局部特写 ↔ 全局关联结构”（各节点空间共存、有真实连线、拉远见全貌）时才用大画布 `cameraSequence` 空间漫游；不要为了凑“一镜到底”把互不相关的多个章节强塞进一个片段里互相淡入淡出。
- **纯帧确定性**：所有状态只由 `frameIndex`、`localFrame`、`progress`、`totalFrames`、`timeSec`、`fps` 和固定种子 `env.rand` / `ctx.motion.createRng` 推导，任意乱序抽帧结果严格一致。禁用外部 `import` / `require`、`Math.random`、`Date`、`performance`、定时器、`requestAnimationFrame`、CSS `transition` / `animation`、外链资源与 DOM 操作。
- **图标与媒体**：需要矢量图标直接用内置 48 枚图标（SVG 用 `ctx.icon`，Canvas 2D 用 `ctx.drawIcon`，完整清单见 `ctx.icons`）；Canvas 2D / Three.js 加载作品素材用 `env.assets.loadImage` / `loadTexture` / `loadGltf`。
- **安全区与高效抽帧**：四周留足 ≥ 48px（8–10%）呼吸边距，底部留 18%（竖屏 ≥ 20%）字幕净空，确保 `t = 0` 即有主体骨架。`propose_custom_scene` 已自动检查溢出、字幕重叠、卡片互遮与首帧空屏；多幕制作时先全部铺完，再用 **1 次批量 `preview`（`mode: storyboard, strategy: "review"` 或一次传齐多幕关键 `frameIndices`）** 集中审片，有修再补查 1 次，避免每写完 1 幕甚至每改 1 版都零散单抽。

## 参考文件

- `styles.md`：**6 套高质感风格完整代码（白板纸卡、微距文档荧光笔、拟真屏幕、撞色 MG、高密度隐喻网络、2.5D 舞台）与 7 种镜头语法**。用 `read_skill`（`name: custom-scene`，`file: styles.md`）读取。
- `recipes.md`：Canvas 2D 请求管线与数据曲线、Three.js PBR 架构推进代码配方。用 `read_skill`（`name: custom-scene`，`file: recipes.md`）读取。
