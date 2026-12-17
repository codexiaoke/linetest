---
name: talking-head
description: 当用户要剪口播、访谈或对镜讲解录像，需要去气口、语气词、重复或加口播包装与画中画时读。
---

# 口播精剪与包装

口播的主角是人和他说的话。目标是让观众觉得“这个人讲得很顺、信息一眼懂”，而不是“剪得很花”。

## 1. 先听懂素材

- 用 `inspect_asset` 看镜头、转写和静音段，确认转写已经完成；仍在识别中时请用户稍等。
- 通读转写，分出三类内容：**要保留的**（完整观点、自然停顿）、**要去掉的**（长气口、“嗯”“那个”、说错重说）、**值得强化或切画面的**（开头钩子、反常识纠偏、3 点方法论、案例演示、关键数字）。

## 2. 一键精剪气口与跳切

用 `propose_auto_edit`（`kind: talking_head_cut`）生成精剪卡：

- `trimLongPauses` 去长气口（`maxPauseSeconds` 约 0.8 秒，`keepPauseSeconds` 留 0.2–0.3 秒呼吸），`removeFillers` 去独立口癖与重复。
- `jumpCutPunchIn` 在跳剪处交替轻推近（`punchInScale` 1.08–1.12），掩盖跳切感；`subtitleStyle` 优先 `cinema`（快节奏竖屏可用 `pill`）。
- 原片仅在素材库时不传 `replaceClipId`；原片已在时间轴上时传 `replaceClipId` 原地替换并顺移后续内容。
- 提交后简报节省时长与去除的气口/口癖数；若 `misalignedClipIds` 非空或 `wordLevelAvailable: false`，如实提醒。

## 3. 检查切点

用 `preview` 抽检跳剪点前后：字头字尾没吃字、句意完整、推近前后人脸不乱跳。有问题用 `supersedesCardId` 重提。

## 4. 头部口播导演手法（精剪接受后叠加）

先用 `search_templates`（`genre: 'talking_head'`）选好统一风格包与画件，再把包装挂在旁白词锚上（细节见 `packaging/references/templates.md`）：

- **主讲出场名牌**：前 3 秒叠 `html_talking_lower_third`（姓名、头衔与身份标签），说完介绍自然退场。
- **重音钩子横幅**：开头反常识提问或强转折打 `html_talking_punch_banner`（9:16 自动落在额头上方安全区，8 字以内最佳）。
- **逻辑要点卡与技术 HUD**：
  - 连续讲 2–4 个要点用 `html_talking_editorial_card`；横屏放人物留白侧，**9:16 竖屏优先 `placement: 'bottom_card'`** 悬在胸口与双行字幕之间不挡脸。
  - 技术口播亮参数用 `html_talking_tech_hud`（支持滚动数字与比例条，同样支持 `bottom_card`）。
  - 单个重音词用 `overlay_keyword_pop` 轻弹出。
- **切出卡与纠偏反差**：
  - 讲到误区纠偏时，保留原声作 L-cut，短暂切出满屏 `html_kinetic_headline`（传 `strikeLine` 红线划掉误区）或 `html_quote_spotlight` 金句卡，再切回人物。
- **画中画与对比分屏**：
  - 切入教程、PPT、原理图（如 `html_principle_architecture`）或网页演示时，用 `overlay_picture_in_picture` 把主讲人缩进角落（横屏推荐 `shape: 'circle'` 圆形头像，或 `shape: 'portrait_card'` 竖卡，自动避让底部双行字幕）。
  - 前后对比或双方案对照用 `overlay_split_screen`（可用 `splitRatio: 0.62` 做主次分明的非对称分屏）。
- **克制原则**：一分钟 3–5 处节奏变化即可，不传 `placement` 时宿主自动避开人脸与主体。

## 5. 声音

口播底乐宁轻勿重：用 `propose_auto_edit`（`kind: audio_package`）铺轻柔底乐（推荐 `-14 dB`），打开人声闪避（`-9 dB`），确保人声清晰透亮，细节见 `voice-audio`。

## 交付前

用 `preview` 抽检开头名牌/钩子、要点卡、画中画切点与结尾，横竖屏都要交付时分别检查，流程见 `review`。
