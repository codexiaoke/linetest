---
name: voice-audio
description: 当用户要写旁白、合成或修改配音、配乐、混音或处理现场声时读。
---

# 配音与声音

先判断什么声音带着观众走。采访看 `inspect_media` 的原话和 `cleanSegments`，用 `place_media` 的 `keepAudio: true` 保留说话人的节奏。需要真人补录才用 `ask_user` 的 `record_voice`。无旁白的段落可让动作、读字或音乐决定镜头长度。

## 旁白与配音

把稿子读顺，给转折和难懂的词留出停顿。先从 `inspect_work` 确认可用音色。`speak_narration` 一次完成建句或改句、语音合成和词级对齐。可指定 `voice`，每句可带 `emotion`、`speed`，双语用 `secondaryText`。例如让现有主画跟随解说伸缩：

```json
{
  "items": [{ "text": "先听脚步。", "atSec": 0 }, { "text": "再看，门已经开了。" }],
  "syncVisualTrack": true
}
```

改句时在对应项带原 `clipId`，保留未改的录音。核对实长、读音、词戳与主画结束点，必要时缩稿重配。只把本批结束时间当作本批结果。音色不可用、合成失败或缺词戳时说明影响。

## 混音

用 `edit_timeline` 的 `set_audio` 配乐与闪避，参考 `audio.md`。用 `preview_canvas` 生成带混音小样，检查字头字尾、原声重复、音乐抢话和段尾突断。只能看帧时说明未试听。
