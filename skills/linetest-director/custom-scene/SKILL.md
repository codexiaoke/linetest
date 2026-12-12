---
name: custom-scene
description: 自定义画面：内置元素和模板做不到时，用 SVG、Canvas 2D 或 Three.js 写确定性的画面代码。需要写自定义动画时读。
---

# 自定义画面

先确认模板和原语真的做不到（见 `packaging` 技能），再写代码。自定义画面最费时间，也最容易出错。

## 提交与返修

- 新画面：`propose_custom_scene` 提交 `summary`、`label`、安全的 `fileName`、`runtime`、`code` 和 JSON `props`。新镜头填目标轨 `trackId`、`startTick`、`durationTicks`；替换已有镜头传 `clipId`，会新建一个候选，旧的保留。
- 返修：先用 `inspect_clip`（`includeSource: true`）读当前采用候选的源码，只改有问题的部分。还没挂到片段上的暂存文件用 `inspect_clip`（`path`）读取。
- 宿主会编译校验，并放进 `scenes/.staging/` 暂存，在待审卡里试看。
- 只是想把已有画面换成内置模板时，直接用 `propose_scene`（`kind: template`，传 `clipId`），不要先读源码再重写。

## 三种运行时

要复刻软件或网页界面、演示点击操作时，不用这里的三种，改用 `html` 运行时，写法见 `ui-replica` 技能。

- `svg` 适合线条、排版和矢量 HUD。导出 `evalFrame(ctx)` 返回 SVG 片段或 `{ svg, elements }`；`elements` 的 `box` 以画布像素提供可检查元素范围。以 `ctx.width`、`ctx.height` 计算位置，插入文本前转义 XML 字符。帧进度可直接驱动属性，例如让 `<rect>` 的宽度取 `ctx.width * 0.7 * ctx.progress`。
- `canvas2d` 适合多层光晕、数据管线和密集线条。可选 `setup(env)` 固定数据，导出 `renderFrame(ctx, state)`，逐帧使用 `ctx.ctx2d` 和 `ctx.clear()` 重画。
- `three` 适合空间架构、材质和运镜。用注入的 `env.THREE`、`env.addons` 和 `env.createComposer` 在 `setup(env)` 初始化，在 `renderFrame(ctx, state)` 以绝对帧求出镜头与物件状态。无后处理时可用 `ctx.render()`。使用宿主管理的场景与 composer；自己持有的额外资源可通过 `dispose(state)` 释放。

## 纯帧、取材与安全区

- 用 `frameIndex`（全片）、`localFrame`（片段内）、`progress`（0–1）、`totalFrames` 和有理数 `fps`。Canvas 2D、Three.js 还可读 `timeSec`。用 `ctx.motion.segment`、`ease`、`lerp`、`spring` 或 `project3D` 推导运动；在 `setup` 用 `env.rand` 或固定种子固化点阵。任意帧应能乱序重复求值，避免逐帧累加位置、时间或随机种子。
- 禁用外部 `import` / `require`、`Math.random`、`Date`、`performance`、定时器、`requestAnimationFrame`、CSS 自动过渡、网络与 DOM。SVG 避免脚本、`foreignObject` 和事件属性。
- Canvas 2D、Three.js 需要媒体时，在 `setup` 按作品内已登记素材 ID 调 `env.assets.loadImage`、`loadTexture` 或 `loadGltf`；提交前核对授权、模型及纹理完整性。
- 需要架构或叙事图标时，直接复用内置 48 枚 24×24 线性矢量图标，无需手写复杂路径：SVG 画面用 `ctx.icon(name, { x, y, size, color, strokeWidth, center: true })`，Canvas 2D 用 `ctx.drawIcon(name, x, y, size, { color, strokeWidth, center: true })`（完整清单见 `ctx.icons`；常用名：`cpu`、`gpu`、`memory`、`database`、`server`、`cloud`、`network`、`globe`、`code`、`terminal`、`git`、`layers`、`workflow`、`spark`、`brain`、`bot`、`bolt`、`rocket`、`shield`、`lock`、`key`、`search`、`chart`、`trending`、`clock`、`timer`、`gauge`、`play`、`mic`、`video`、`image`、`file`、`folder`、`check`、`alert`、`info`、`arrow_right`、`arrow_up`、`arrow_down`、`refresh`、`user`、`users`、`message`、`mail`、`star`、`target`、`flag`、`trophy`）。
- 颜色取成片 `theme`；横屏与竖屏分别构图。给画面边缘留 8–10%，底部留 18%（竖屏至少 20%）给字幕。先抽起点、峰值和终点，再乱序复查有变化的帧；Canvas 2D、Three.js 的内部文字和物体位置必须实际看图。

## 参考文件

`recipes.md`：层次光晕与请求管线（Canvas 2D）、信息图卡片与曲线（Canvas 2D）、PBR 架构节点与推进运镜（Three.js）三套可直接改用的完整代码。用 `read_skill`（`name: custom-scene`，`file: recipes.md`）读取。
