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
- 每个镜头带画质信号 `quality`：`grade` 是 `good`（没发现问题）、`warn`（轻微）、`bad`（明显），`issues` 列出问题：`blurry` 模糊、`dark` 过暗、`overexposed` 过曝、`shaky` 抖动、`unusable` 疑似废片。没有 `quality` 表示还没分析完，不等于画面没问题。
- 画质信号是机器按清晰度、亮度和晃动算的，会误判：刻意的虚焦、夜景、快速运镜都可能被标成问题。`bad` 的镜头要用就先抽帧看一眼；标了 `unusable` 但你看着能用，告诉用户这是机器标的，问一句再用。
- 每个镜头还带构图 `composition`（人脸数、主体类别和位置、画内文字、空白区），用来判断“主体是否入画”和片名、地点标签放哪儿，用法见 `packaging` 技能。它只看镜头中间一帧，拿不准时抽帧看。

## 2. 挑镜头、排顺序

- 每个场景挑最好的 1–3 个镜头，挑动作完整、主体清楚的段落。明显的废片不要：口袋里误录、对焦失败、严重晃动、过暗过曝。
- `vlog_montage` 只在你没给 `sourceRange`、由工具自己挑段时跳过 `unusable` 的镜头，`bad` 的镜头只在别无选择时用。所选素材全是废片时工具会报错，这时如实告诉用户，不要硬塞。
- 你给了 `sourceRange` 就原样使用，不会因为画质被截短。和疑似废片重叠时，结果里的 `qualityWarnings` 会列出重叠的那一段和问题；用户明确要这段就照用，并顺带告诉用户机器标了什么。
- 默认按“出发 → 抵达 → 细节或漫步 → 日落或高潮 → 尾声”排，也可以按地点或主题分段。开头用最有画面感的镜头当钩子。
- 素材很多时，先跟用户确认想要多长、什么情绪、哪些片段一定要有。

## 3. 一键踩点剪辑

多段实拍剪成踩点 vlog，用 `propose_auto_edit`（`kind: vlog_montage`），一次生成剪辑、调色、底乐、环境音和包装：

- **`clips`**：按顺序列出镜头，每项 `{ assetId, sourceRange, role }`。`sourceRange` 是要用的那一段，单位是 tick：`{ startTick, endTick }`（60,000 = 1 秒，不要写成秒）；素材开头带时间码或晃动的部分避开；`role` 为 `establish`（交代环境）/ `detail`（细节）/ `action`（动作）/ `climax`（高潮）/ `closing`（收尾），决定镜头时长和入场方式，不填就按顺序推断。单个镜头还可以设 `speed`、`gentleZoom`、`colorGrade`。
- **节奏 `pace`**：`relaxed` 舒缓、`coastal_vlog` 默认、`highlight_fast` 高光快剪。`targetDurationTicks` 指定总长（3–180 秒）。
- **调色 `colorGrade`**：海岸白天用 `coastal_film`，日落用 `golden_hour`，夜景用 `night_glow`，清新日常用 `fuji_fresh`，电影感用 `cinematic_teal`。`colorIntensity` 调强度。
- 默认海风节奏在 120 BPM 时给建立镜 3 秒，细节和动作各 2 秒，高潮与收尾各 4 秒。需要贴合特定鼓点时用单镜 `transitionKind` 指定入场方式，`cut` 保留硬切。
- `transitionStyle: smooth` 在动作与换景时交替使用甩镜（`whip_pan`）和硬切，跨角色切入细节用焦外合焦（`blur_dissolve`），高潮进暖光漏光（`light_leak`），收尾用胶片闪光（`film_flash`）。`clean` 只在高潮和收尾设转场，`cinema` 偏向漏光、柔焦和淡黑收尾。
- 默认底乐 `coastal_breeze`，日落慢镜可换 `sunset_lofi`。底乐增益 `bgmGainDb` 默认 +8 dB，海浪 `ambienceGainDb` 默认 −2 dB。海边预设的成片响度目标约 −16 至 −14 LUFS。外部音乐用 `bgmAssetId`，按素材实际响度调增益；非海边题材可关闭 `includeOceanAmbience`。
- `includeTransitionSfx` 默认开启。甩镜与胶片闪光配轻气流声，拍立得入场配弹出声，自动音效至少间隔 2 秒。现场原声重要时可关闭。
- 全段 `letterbox` 加宽银幕黑边，可选 `filmStock` 胶片角标、日期和底部短句，纯黑边传 `{}`。首镜 `openingTitle` 显示片名；单镜用 `locationStamp: { location }` 标坐标、`polaroidNote: { title, note }` 留手帐便签、`chapterCard: { chapter, title }` 分章，或 `cameraRec: {}` 加复古取景框。片名优先占用首镜文字位置，取景框和黑边各有独立轨道。单镜包装在下一次转场前退场，短镜没有足够展示时间时会跳过。

提交前把挑了哪几段、为什么这样排，用一两句话告诉用户。

## 4. 局部返修

蒙太奇卡被接受后，个别地方不满意再单独改：

- 换镜头或调取段：`propose_timeline_edit` 的 `trim_clip`、`add_take`，以及 `set_media_playback`（变速）。蒙太奇里的镜头不带原声，`add_take` 新加的视频候选默认会带原声，要和其他镜头一致就写 `"sourceAudio": { "mode": "off" }`；想留住这句现场声再开。
- 单个镜头调色：`add_effect` 加 `color_grade`，见 `packaging` 技能的 `effects.md`。
- 额外的地点、时间、花费标签：用透明包装模板 `overlay_location_stamp`，或原语 `callout_card`，放在新场景的第一个镜头上，2–3 秒后退场。字要少，样式统一。

## 5. 检查

用 `preview`（`mode: storyboard`）把全片抽成胶片图看节奏是否拖沓，再用 `mode: frames` 看切点两侧的动作衔接、肤色和地平线，确认片名、邮戳和黑边没有压住主体。横屏素材要发竖屏平台时，见 `portrait` 技能。流程见 `review` 技能。
