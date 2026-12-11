---
name: vlog
description: vlog 与生活记录：从一堆实拍里挑镜头、按时间地点组织段落、跟音乐踩点剪辑、调色、加片名和地点标签。用户要剪旅行、海边、日常、活动记录时读。
---

# vlog

vlog 的魅力是“和我一起经历这一天”。观众要的是氛围、节奏和几个让人记住的瞬间，不需要信息量。

## 1. 看懂素材

- 用 `get_work_outline`（`includeAssets: true`）列出全部素材，再用 `inspect_asset` 逐个看镜头切分和关键帧拼图（镜头默认就会返回，`include` 只用来额外要逐词时间或关键帧拼图），判断每个镜头拍了什么、能不能用。
- 要确认细节（是否虚焦、是否晃动、主体是否入画）时，用 `inspect_asset` 的 `frameAtSec` 抽原片帧看。
- 有人声的素材看转写，找出值得保留的现场原声（笑声、感叹、一句有意思的话）。
- 音乐或带节奏的素材，分析结果里会有拍速 `bpm` 和拍点 `beats`。
- 软件还没有画质评分和人脸检测，判断要靠你看图。看不准时问用户。

## 2. 挑镜头、排顺序

- 每个场景挑最好的 1–3 个镜头，挑动作完整、主体清楚的段落。明显的废片不要：口袋里误录、对焦失败、严重晃动、过暗过曝。
- 默认按“出发 → 抵达 → 细节或漫步 → 日落或高潮 → 尾声”排，也可以按地点或主题分段。开头用最有画面感的镜头当钩子。
- 素材很多时，先跟用户确认想要多长、什么情绪、哪些片段一定要有。

## 3. 一键踩点剪辑

多段实拍剪成踩点 vlog，用 `propose_auto_edit`（`kind: vlog_montage`），一次生成剪辑、调色、底乐、环境音和包装：

- **`clips`**：按顺序列出镜头，每项 `{ assetId, sourceRange, role }`。`sourceRange` 是要用的那一段，单位是 tick：`{ startTick, endTick }`（60,000 = 1 秒，不要写成秒）；素材开头带时间码或晃动的部分避开；`role` 为 `establish`（交代环境）/ `detail`（细节）/ `action`（动作）/ `climax`（高潮）/ `closing`（收尾），决定镜头时长和入场方式，不填就按顺序推断。单个镜头还可以设 `speed`、`gentleZoom`、`colorGrade`、`locationStamp`。
- **节奏 `pace`**：`relaxed` 舒缓、`coastal_vlog` 默认、`highlight_fast` 高光快剪。`targetDurationTicks` 指定总长（3–180 秒）。
- **调色 `colorGrade`**：海岸白天用 `coastal_film`，日落用 `golden_hour`，夜景用 `night_glow`，清新日常用 `fuji_fresh`，电影感用 `cinematic_teal`。`colorIntensity` 调强度。
- **转场 `transitionStyle`**：`clean` 硬切为主，`smooth` 默认，`cinema` 更多叠化。
- **音乐**：默认用海风底乐 `coastal_breeze`；日落、慢镜头可换 `sunset_lofi`。用户有自己的音乐时，传 `bgmAssetId`，剪辑会踩用户音乐的拍点。`includeOceanAmbience` 叠加海浪环境音，非海边题材关掉。
- **包装**：`openingTitle` 开场片名，每个镜头的 `locationStamp` 地点邮戳，`letterbox` 宽银幕黑边加底部短句和日期。

提交前把挑了哪几段、为什么这样排，用一两句话告诉用户。

## 4. 手动精修

蒙太奇卡被接受后，个别地方不满意再单独改：

- 换镜头或调取段：`propose_timeline_edit` 的 `trim_clip`、`add_take`，以及 `set_media_playback`（变速）。
- 单个镜头调色：`add_effect` 加 `color_grade`，见 `packaging` 技能的 `effects.md`。
- 额外的地点、时间、花费标签：用透明包装模板 `overlay_location_stamp`，或原语 `callout_card`，放在新场景的第一个镜头上，2–3 秒后退场。字要少，样式统一。

## 5. 检查

用 `preview`（`mode: storyboard`）把全片抽成胶片图看节奏是否拖沓，再用 `mode: frames` 看切点两侧的动作衔接、肤色和地平线，确认片名、邮戳和黑边没有压住主体。横屏素材要发竖屏平台时，见 `portrait` 技能。流程见 `review` 技能。
