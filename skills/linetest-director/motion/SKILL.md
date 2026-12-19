---
name: motion
description: 当要给图解、字卡、包装或界面画面设计动效、镜头运动和入场节奏时读。
---

# 动效与节奏

动效为讲述服务。每个动作都要有目的：引导视线、表达因果或变化、交代空间关系。说不出目的的动作就删掉，让画面停稳。

## 一次一个主动作

- 同一时刻只有一个主要动作，其他元素静止或用 `ctx.motion.spotlightDim` 压暗。
- 节奏是「动、停、读、再动」。文字和数值落定后停住，等观众读完再进入下一个动作。镜头在运动时不出现新的文字。
- 快慢要交替。重要揭示前留 0.3–0.5 秒停顿，揭示本身干脆利落。

## 时长

| 动作               | 时长            |
| ------------------ | --------------- |
| 小元素入场、高亮   | 0.25–0.4 秒     |
| 卡片、面板、图表   | 0.4–0.6 秒      |
| 场景切换、镜头推拉 | 0.6–1.2 秒      |
| 退场               | 入场的 70% 左右 |

同组元素错峰 0.06–0.12 秒依次出现，整组入场总时长不超过 0.8 秒。

## 缓动

- 入场用 `easeOutCubic` 或 `easeOutQuart`：快速进入、轻轻停住。
- 从一处移动到另一处用 `easeInOutCubic`。
- 弹性的 `easeOutBack` 和 `springPop` 只给需要强调的小元素，一屏最多一个。
- `linear` 只用于本来就匀速的过程：进度、流动、计时、匀速平移。
- 大幅度、长距离的运动用 `easeInOutQuart` 或 `easeInOutExpo`，起止更沉稳。

## 连续性

- 同一个对象从一种状态变到另一种状态时，插值它的位置、大小、颜色和圆角，让它连续变形过去，不要淡出后换一个新元素。
- 相邻两个画面里的同一对象，位置尽量衔接：上一拍结束在右上角，下一拍就从右上角开始。
- 镜头推近细节时 `zoom` 一般在 1.1–1.6 之间，推近后停稳再讲，讲完再拉回。避免整段持续漂移。
- 照片和静止画面的缓推在 3–8 秒内放大不超过 5%，方向和画面的视觉动线一致。

## 和声音对齐

- 动作起点比对应关键词早 0.1–0.2 秒，在这个词读完前落定。数字、进度和结论的对齐要求见 `explainer`。
- 有底乐时，大的切换和揭示可以落在重拍上。音效用 `align: "peak"` 卡点，写法见 `voice-audio` 的 `audio.md`。
- 用 `inspect_work` 的 `clipId` 加 `includeWords: true` 读实际词戳，按实测时间写关键帧，不按估算写。

## 运行时工具

所有动画都由 `ctx.timeSec` 或 `ctx.progress` 计算，跳到任意一帧结果都相同。常用的 `ctx.motion` 函数：

- `ease(name, p)`：按缓动名称把 0–1 的进度映射成曲线值。可用名称有 `linear`、`snappy`、`smooth`、`easeOutCubic`、`easeInOutCubic`、`easeOutQuart`、`easeInOutQuart`、`easeOutExpo`、`easeInOutExpo`、`easeOutBack`、`easeOutElastic`。
- `beat(t, startSec, durationSec, easeName?)`：从某一秒开始、持续一段时间的 0→1 进度，适合大多数入场。
- `stagger(index, t, startSec, stepSec, durationSec, ease?)`：错峰入场进度。
- `springPop(t, startSec, { stiffness, damping })`：弹性出场。
- `keyframes(t, [{ at, value, ease? }])`：标量关键帧。
- `cameraSequence(t, [{ at, x, y, zoom, ease? }])`：关键帧镜头，返回 `{ x, y, zoom }`。
- `spotlightDim(t, startSec, endSec, { dimOpacity, fadeSec })`：其余元素的透明度。
- `createRng(seed)`：固定种子的随机数，替代真随机。

完整示例见 `custom-scene` 的 `styles.md`。

## 检查

用 `preview_canvas` 加 `video: true` 出小样连看：有没有几个元素同时乱动、动作是否在词读完前落定、读字时画面是否停稳。再抽查运动中段的帧，确认元素没有穿模、被裁切或挡住字幕。
