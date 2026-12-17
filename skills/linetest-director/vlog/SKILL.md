---
name: vlog
description: 当用户要剪旅行、海边、日常或活动记录，需要挑镜头、踩点剪辑、调色或加片名地点标签时读。
---

# vlog

vlog 的魅力是「和我一起经历这一天」：氛围、节奏和几个让人记住的瞬间比信息量重要。

## 1. 看懂素材

- `get_work_outline`（`includeAssets: true`）列出素材，再 `inspect_asset` 看镜头切分、关键帧、转写、`bpm` 与 `beats`；要确认虚焦、晃动、主体入画时用 `frameAtSec` 抽原片帧。
- 每个镜头的 `quality`（`good` / `warn` / `bad`，`issues` 含 `blurry`、`dark`、`overexposed`、`shaky`、`unusable`）是机器估算，刻意虚焦、夜景、快速运镜会被误判；`bad` 或 `unusable` 要用时先抽帧看并告诉用户。`composition` 用来判断主体是否入画与标签位置（见 `packaging`）；有人声的素材看转写，留下值得保留的现场原声。

## 2. 叙事节奏：起承转合

- **起**：用最有画面感的镜头当钩子，交代出发或场景。
- **承**：抵达与漫步，细节与动作镜头交替，景别不连续雷同。
- **转**：情绪起伏的节点，例如换地点、天气或心情变化，用转场和音乐重拍卡点。
- **合**：日落、高潮后的尾声，放慢节奏，留一两句收尾的话或安静的环境音。
- 每个场景挑 1–3 个动作完整、主体清楚的镜头，废片不要；素材很多时先跟用户确认时长、情绪和必留片段。
- 现场原声与环境声先于音乐考虑：下一镜声音可提前进入（J-cut），上一句可压过切点（L-cut），做法见 `voice-audio/references/audio.md`。

## 3. 一键踩点剪辑

用 `propose_auto_edit`（`kind: vlog_montage`），一次生成剪辑、调色、底乐、环境音和包装。参数枚举以工具 Schema 为准，要点：

- `clips`：按顺序给 `{ assetId, sourceRange, role }`，`sourceRange` 单位是 tick（60,000 = 1 秒）；`role` 为 `establish`、`detail`、`action`、`climax`、`closing`，决定时长与入场。你给的 `sourceRange` 会原样使用；与疑似废片重叠时看 `qualityWarnings`。所选素材全是废片时工具会报错，如实告诉用户。
- `pace`：`relaxed`、`coastal_vlog`（默认）、`highlight_fast`；`targetDurationTicks` 指定总长。
- `colorGrade`：海岸白天 `coastal_film`、日落 `golden_hour`、夜景 `night_glow`、清新日常 `fuji_fresh`、电影感 `cinematic_teal`。
- `transitionStyle`：`smooth`、`clean`、`cinema`，转场语义见 `packaging/references/effects.md`。
- 底乐默认 `coastal_breeze`，日落慢镜可换 `sunset_lofi`；外部音乐用 `bgmAssetId`，非海边题材可关闭 `includeOceanAmbience`。其余数值以 `voice-audio/references/audio.md` 为准。
- 包装：`openingTitle` 片名、`locationStamp`、`polaroidNote`、`chapterCard`、`cameraRec`、`letterbox`。

提交前用一两句话告诉用户挑了哪几段、为什么这样排。

## 4. 局部返修与检查

- 换镜头或调取段用 `trim_clip`、`add_take`、`set_media_playback`；蒙太奇镜头不带原声，`add_take` 新候选要与其他镜头一致时写 `"sourceAudio": { "mode": "off" }`。单镜调色用 `color_grade`（见 `packaging/references/effects.md`）；额外地点或花费标签用 `overlay_location_stamp`，2–3 秒后退场。
- 用 `preview`（`mode: storyboard`）看节奏，再 `mode: frames` 看切点两侧的动作衔接、肤色和地平线；横屏素材发竖屏见 `portrait`；流程见 `review`。
