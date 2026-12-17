---
name: custom-scene
description: 当用户要做模板和原语无法表达的画面，需要用 HTML、Canvas 2D、Three.js 或 SVG 写确定性动态画面时读。
---

# 自定义画面

先确认模板、原语都不够用（决策见 `packaging/SKILL.md`），再动笔。色板与版式搭配、动效 API 速查见 `styles.md`，Canvas 2D 与 Three.js 配方见 `recipes.md`（`read_skill`，`name: custom-scene`，`file`）。

## 提交与返修

1. 新画面用 `propose_custom_scene`：`summary`、`label`、纯文件名 `fileName`（如 `scene-01-hook.ts`，不含 `scenes/` 前缀）、`runtime`、`code`、纯 JSON `props`。
2. 新镜头填 `trackId`、`startTick`、`durationTicks`；替换已有镜头传 `clipId`，会新建候选并保留旧的。
3. `props` 只放字面值，不支持 `{"$var": "..."}` 变量绑定。
4. 一条 45–90 秒的片子拆成 4–7 个独立片段（每幕约 6–15 秒），每幕可单独定稿与返修，并可混用不同运行时。
5. 返修复用刚提交的源码，缺源码才 `inspect_clip`（`includeSource: true`）；已接受的画面用原 `clipId` 加新候选。
6. 只想换成内置模板时直接 `propose_scene`（`kind: template`，传 `clipId`），不必先读源码。文字溢出按诊断的选择器与像素差定位：留足行高与换行空间，连续出错就简化嵌套。

## 运行时选择

1. `html`：叙事、界面、证据、纸卡、对比幕的首选。导出 `renderFrame(ctx)`，返回 `{ html, css, camera, highlights }`，可选 `pointerPath(ctx)`。软件操作演示见 `ui-replica`。
2. `canvas2d`：数据图、关系网、动态曲线与粒子。可选 `setup(env)`，导出 `renderFrame(ctx, state)`，逐帧用 `ctx.ctx2d` 重画。
3. `three`：真实光照材质、2.5D 或 3D 空间。在 `setup(env)` 初始化，在 `renderFrame(ctx, state)` 以绝对帧求出状态。
4. `svg`：轻量矢量线条、几何图解与 HUD，导出 `evalFrame(ctx)`。

## 纯确定性

状态只由 `frameIndex`、`localFrame`、`progress`、`totalFrames`、`timeSec`、`fps` 和固定种子（`env.rand`、`ctx.motion.createRng`）推导，任意乱序抽帧结果一致。不使用外部 import、`Math.random`、`Date`、`performance`、定时器、`requestAnimationFrame`、CSS `transition` / `animation`、外链资源与 DOM 操作。

## 镜头与动势

1. `ctx.motion.cameraSequence(timeSec, keyframes)` 同步返回 `{ x, y, zoom }` 直接赋给 `camera`：一次干脆滑移到目标中心，讲解停顿时 `x / y` 不动，平述只做原地 1.00→1.02 呼吸。
2. 大世界画布先把坐标归一化为 `worldX / WORLD_W` 再传入（`x / y` 钳位在 0–1），返回值乘回世界坐标；相邻区域中心间距留足，任何停靠帧边缘不露出半截内容。大画布只用于确有「局部 ↔ 全局」空间关系的单个章节。
3. 出场用 `springPop` 做弹性落位；未到出场时刻的结论保持 `opacity: 0`，不提前露出。
4. 强调重点用 `spotlightDim` 压暗其余元素，一帧一个焦点；列表错峰入场用 `stagger`。
5. 首帧即成画：`t = 0` 时主载体已完整可见。幕尾与转场的衔接节拍见 `packaging/references/effects.md`。

## 其他要点

- 图标用内置 48 枚（SVG 用 `ctx.icon`，Canvas 2D 用 `ctx.drawIcon`，清单见 `ctx.icons`）；Canvas 2D 与 Three.js 加载素材用 `env.assets.loadImage` / `loadTexture` / `loadGltf`。字幕净空与安全边距遵循 `packaging/SKILL.md`。
- 多幕先全部铺完，再用一次批量 `preview`（`mode: storyboard, strategy: "review"`）集中审片。
