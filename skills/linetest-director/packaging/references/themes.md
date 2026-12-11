# 成片主题与字幕

## 五套成片主题

用 `propose_timeline_edit` 提交 `set_visual_theme`，给 `visualTheme` 传完整色板、字体、`presetId` 和 `surfacePattern`。成片主题由作品决定，与工作台外观隔离。

| `presetId`       | 场景               | `surfacePattern` | `background` / `foreground` / `accent` | `fontFamily` |
| ---------------- | ------------------ | ---------------- | -------------------------------------- | ------------ |
| `cyber_dark`     | 暗底代码、深空系统 | `dots`           | #0b101b / #f8fafc / #38bdf8            | sans-serif   |
| `draft_paper`    | 手绘纸稿、科普     | `paper`          | #f7f3ea / #1c1917 / #d97706            | serif        |
| `blueprint`      | 工程蓝图、链路拆解 | `blueprint`      | #0d2542 / #e0f2fe / #38bdf8            | sans-serif   |
| `review_light`   | 同尺度数据对比     | `grid`           | #f4f6f9 / #0f172a / #10b981            | sans-serif   |
| `editorial_warm` | 论文精读、课程口播 | `clean`          | #fafaf7 / #18181b / #6366f1            | sans-serif   |

默认推荐 `subtitleStyle: "cinema"`。在旁白 `text` 写 `**缓存命中**` 只突出关键术语，默认使用成片强调色，可用 `subtitleHighlightColor` 调对比度。双语译文填在同一候选的 `secondaryText`，共享台词时间，导出时传 `bilingual: true`。复杂背景先压暗字幕下方，仍读不清时选择 `bar` 底条或 `pill` 胶囊。字号受画幅和行长影响，缩句后检查实帧。

## 四套成片搭配

| 用途            | 成片主题         | 字幕                             | 底乐 / 微音效              | 镜头安排                                 |
| --------------- | ---------------- | -------------------------------- | -------------------------- | ---------------------------------------- |
| 深空科技科普    | `cyber_dark`     | `cinema`，电青高亮               | `cosmic_pad` / `ding`      | 线框球交代范围，重要节点亮起时轻响一次   |
| 纸稿知识讲解    | `draft_paper`    | `cinema`，琥珀高亮，亮底检查对比 | `minimal_focus` / `swoosh` | 图解逐步摊开，荧光笔在术语处出现         |
| 工程蓝图拆解    | `blueprint`      | `cinema`，冰蓝高亮               | `tech_pulse` / `type`      | 先全链路，随一次请求移动，代码只响关键步 |
| 9:16 竖屏短视频 | `editorial_warm` | `cinema`，短句大字与靛蓝高亮     | `documentary_bass` / `pop` | 上标题、中央单主体，证据逐项弹出         |

深浅主题以素材和阅读环境为准。对比颜色会改变观众读序，配合层级与位置；音效只跟关键变化走。
