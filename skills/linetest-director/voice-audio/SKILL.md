---
name: voice-audio
description: 当用户要写旁白、配音合成、处理读音、配乐或音效时读。
---

# 配音与声音

话是主时钟：先定旁白与配音，再按真实时间铺画面和声音。

## 写旁白

- 写口语表演稿：先抛与观众相关的问题或反差，再把过程揉成顺口短句。主句 10–22 字，穿插 4–8 字短转折或反问；一气呵成的句子不拆成三四个逗号。
- 重点词写成 `**关键词**` 自动高亮；反转句前留约 0.3 秒气口。
- 有时长范围时，中文旁白按 **4.8–5.2 字/秒**（合成语速倍率 1.15–1.20）估算字数；纪录片或舒缓叙事可放慢。写完先核对总字数。
- 双语译文写在同一候选的 `secondaryText`。
- 空人声轨先用一次 `propose_timeline_edit` 批量 `add_clip`，每段旁白一个片段，`payload` 为 `{kind:"narration", text, words:[]}`；已有片段只改文案用 `propose_narration`（`mode: text`）。

## 读音

先看 `get_work_outline` 的读音词典。易读错的术语、缩写、多音字用 `set_pronunciation_dict` 补上，提交完整列表并保留已有条目。字幕仍显示原文。

## 合成配音

用 `propose_narration`（`mode: synthesize`）：

- 改一句传 `clipIds`；整片或多句传多个 ID 或省略列表自动补配，并传 `syncVisualTrack: true` 让画面跟着配音伸缩。
- 语气：全局 `speed`、`emotion`、`pitch`，按幕用 `emotionsByClip`、`speedsByClip`（0.5–2.0）；钩子偏紧张、解决段偏轻快、收尾平稳。不支持情感参数的驱动自动忽略。
- `retimeStrategy` 默认 `ripple`，用户要求总时长不变时用 `compress_gaps`；直接复用返回的 `rangesByClip` 与 `wordsByClip` 编排行与卡点。
- 以回执秒数核对实长：超上限按目标与实长之比压稿（`textsByClip` 可一次改多句）再重配，达标后铺画；不裁剪或重叠录音凑时长。
- 配音后向用户说明 `clampedMainClips`、`beatsNeedRealign` 和失败的句子；沿用用户设置里启用的配音配置，没有可用配音时如实说明。

## 其他

- 纯字幕、纯音乐的片子用 `propose_auto_edit`（`kind: silent_pacing`）按阅读速度排时；视频入轨默认保留原声，口播、采访、现场声直接复用，变速、倒放、定格、循环的镜头没有原声。
- 配乐、闪避、微音效的数值与写法见 `audio.md`（`read_skill`，`name: voice-audio`，`file: audio.md`）。
