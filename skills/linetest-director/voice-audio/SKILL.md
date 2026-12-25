---
name: voice-audio
description: 当用户要合成或修改配音、配乐、音效、混音或处理现场声时读。
---

# 配音与声音

先判断什么声音带着观众走。采访看 `inspect_media` 的原话和 `cleanSegments`，用 `place_media` 的 `keepAudio: true` 保留说话人的节奏。需要真人补录才用 `ask_user` 的 `record_voice`。无旁白的段落可让动作、读字或音乐决定镜头长度。

音效用 `inspect_work` 的 `sfxQuery` 找，例如「脚步」「环境 鸟」「转场」。用 `set_audio.sfx` 铺底或给动作打点，具体写法见 `references/audio.md`。

## 旁白与配音

先用 `inspect_work` 看 `outline.inventory` 里的 `speechEngine.hint` 和 `speechProfiles`。用户指定了音色 ID 就沿用。若只说“用配好的配音”，而默认档仍用 `male-qn-qingse` 等早期基础音色，沿用配置档，按题材从提示中选更有表现力的 `voice`。同一批用同一音色。向用户提到音色时，用 `speechProfiles` 里的 `voiceLabel`，例如「轻松讲解（男 · 推荐）」。没有 `voiceLabel` 时只说「默认配音」或音色 ID，不要从 ID 的字母猜男女和年龄。

- 稿子的内容、重点和句式按 `script` 写。这里只管怎么念：一句里不要在二十字内连打三四个逗号切碎语流。相邻句紧接或只留 0.08 ~ 0.15 秒气口，重转折也不超过 0.25 秒。中文短视频按全片实长核对，目标约 5.5 ~ 6.5 字/秒。
- 在驱动支持的范围内按段定 `emotion`，同一段保持一种情绪，只在转折句换。以 MiniMax 为例，开场抛悬念用 `curious` 或 `surprised`，揭示冲突或风险用 `urgent` 或 `warning`，共情用 `sad`，揭晓办法用 `excited` 或 `happy`，克制收束用 `calm`。
- 科普、解读和短视频默认传 `speed` 1.12 ~ 1.22，仅严肃纪实的沉静段用 1.0 ~ 1.06。以当前驱动提示为准，避免全程 1.0 无情绪平读。

用 `speak_narration` 一次完成建句或改句、语音合成和词级对齐。双语用 `secondaryText`。例如让现有主画跟随解说伸缩：

```json
{
  "voice": "Chinese_casual_instructor_nv1",
  "items": [
    { "text": "为什么冰能浮在水上？", "atSec": 0, "emotion": "curious", "speed": 1.15 },
    { "text": "水结成冰后密度变小了。", "emotion": "excited", "speed": 1.15 }
  ],
  "syncVisualTrack": true
}
```

改句时在对应项带原 `clipId`，保留未改的录音。核对实长、读音、词戳与主画结束点，必要时缩稿重配。只把本批结束时间当作本批结果。音色不可用、合成失败或缺词戳时说明影响。

用户明确要求**不要底部字幕 / 无字幕**时，仍须用 `speak_narration` 将配音留在旁白轨（保留时间轴台词可读性、逐词词戳与人声自动闪避），再经 `edit_timeline` 把对应旁白片段的 `transform` 设为 `{ "opacity": 0 }` 隐藏画面字幕；不要把旁白拆成普通音频轨里的 `tts-*` 文件。

## 混音

用 `edit_timeline` 的 `set_audio` 配乐与闪避，参考 `audio.md`。底乐按片子的情绪选，不按片种选；如果当前作品属于系列课程，先看 `inspect_work` 返回的 `courseUsedBgm`，尽量避开同系列其他课节已用过的底乐。对跟随画面横向位移的转场或飞行物件，可为 `set_audio.sfx[]` 传入 `pan`（`-1` 全左到 `1` 全右，或 `[起始, 结束]` 如 `[-0.6, 0.6]`）增强方位感。用 `preview_canvas` 生成带混音小样，检查字头字尾、原声重复、音乐抢话和段尾突断，提醒用户也可用预览栏的「手机外放监听」核对单声道清晰度。只能看帧时说明未试听。
