# 成片主题与字幕

用 `propose_timeline_edit` 提交 `set_visual_theme`，传完整色板、字体、`presetId` 和 `surfacePattern`。成片主题由作品决定，与工作台外观隔离。一条片子只用一套主题：1 个底色系统、1 个主强调色、最多 1 个辅色。

| `presetId`       | 场景                       | `surfacePattern` | 背景 / 前景 / 强调          |
| ---------------- | -------------------------- | ---------------- | --------------------------- |
| `cyber_dark`     | 暗底代码、系统全景         | `dots`           | #0b101b / #f8fafc / #38bdf8 |
| `draft_paper`    | 纸稿手绘、科普             | `paper`          | #f7f3ea / #1c1917 / #d97706 |
| `blueprint`      | 工程蓝图、链路拆解         | `blueprint`      | #0d2542 / #e0f2fe / #38bdf8 |
| `review_light`   | 同尺度数据对比             | `grid`           | #f4f6f9 / #0f172a / #10b981 |
| `editorial_warm` | 论文精读、课程、竖屏短视频 | `clean`          | #fafaf7 / #18181b / #6366f1 |

自定义画面的色板对照见 `custom-scene/references/styles.md`，两处口径一致：暖纸白用 `draft_paper` 系，暗调用 `cyber_dark` 系。

## 字幕

- 默认 `subtitleStyle: "cinema"`；旁白里用 `**关键词**` 标出强调词，`subtitleHighlightColor` 可调对比度。
- 双语译文填同一候选的 `secondaryText`，导出时传 `bilingual: true`。
- 复杂背景先压暗字幕下方，仍读不清再选 `bar` 底条或 `pill` 胶囊。缩句后检查实帧。

## 搭配参考

| 用途         | 主题             | 底乐 / 微音效              |
| ------------ | ---------------- | -------------------------- |
| 深空科技科普 | `cyber_dark`     | `cosmic_pad` / `ding`      |
| 纸稿知识讲解 | `draft_paper`    | `minimal_focus` / `swoosh` |
| 工程蓝图拆解 | `blueprint`      | `tech_pulse` / `type`      |
| 竖屏短视频   | `editorial_warm` | `documentary_bass` / `pop` |
