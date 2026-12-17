---
name: talking-head
description: 当用户要精剪口播或访谈，处理气口、语气词、重复、跳剪或画中画时读。
---

# 口播精剪

用 `inspect_media` 按 `query` 找原话，再按 `assetId` 读上下文。`cleanSegments` 给出已过滤口癖、重复和长气口的候选句段 `{ inSec, outSec, text }`。对照转写确认否定词、限定条件和说话人，保留有情绪的停顿。仅有句级时间时，不猜句内删词的位置。缺转写时先看分析状态，云端识别须经 `ask_user` 的 `transcribe_consent` 授权。

- 按原片入出点用 `edit_timeline` 的 `place_media` 顺接，`keepAudio: true` 保留原声。已上轨的部分先读 `inspect_work`，避免再放一遍。不要把自动筛选当作已剪好的成片。
- 补配旁白用 `speak_narration`，按段落情绪逐句设 `emotion`，用明快的 `speed` 接住原声节奏，避免句间空等。
- 用 `framesAtSec` 看切点两边的脸、手势和视线。跳剪可试 `zoom: { scale: 1.12, target: "face" }`。多人同框要核对焦点，必要时用静音 B-roll 覆盖跳点，让说话声继续。
- 讲到证据时用 `write_scene` 让图解和讲者同框。名牌与重点词放在实际留白处，随话题退场，查双语字幕是否挡嘴。底乐用 `set_audio` 开启闪避。
- 用 `preview_canvas` 看表情是否跳变，再出带混音小样听字头、尾音和呼吸。裁掉的时间与已生效的改动以回执为准。
