---
name: timeline-basics
description: 当需要按秒安排多轨剪辑、处理修改卡、定稿锁或恢复失败时读。
---

# 时间轴与审阅

用 `inspect_work` 看当前采用的片段和批注，传 `clipIds` 核对词戳、候选与锁。使用回执里的真实 ID。`inSec`、`outSec` 取原片的哪一段，`atSec` 放到作品的哪一秒，`durationSec` 持续多久。画面代码中的 `timeSec` 从该片段开头算。

- `main` 承载主叙事。`edit_timeline` 的 `place_media` 与 `write_scene` 可交替顺接，省略 `atSec` 自动接到末尾。检查开头、切点和尾句，避免意外黑场。
- `overlay` 放 B-roll 或透明代码包装，标明出场时刻，宿主自动避碰分轨。轨道不冲突仍可能遮住脸或字幕，抽帧再看。
- `voice` 放旁白。`speak_narration` 合成后按实际词戳卡点。现场人声可随视频保留，避免与旁白重复。
- `audio` 放底乐与音效。`set_audio` 可让音乐在人声出现时退让。下一镜声音先入是 J-cut，上一镜尾音延续到下一画面是 L-cut。

剪辑由宿主生成修改卡。相关操作可放进同一组 `ops`。逐项审批时等接受再依赖新片段，自动接受时核对回执再继续。整片方案里注意前后依赖，拒绝或过期后重读作品。定稿锁只能由用户解除。

返修只动反馈涉及的部分，改后用 `preview_canvas` 核对前后衔接。撤回用 `edit_timeline({ withdrawCardId, reason })`，已生效的改动以撤销卡实际状态为准。编排示例见 `commands.md`，常见失败见 `recovery.md`。
