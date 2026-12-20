# 成片主题与字幕

成片由作品主题和镜头内容决定，与工作台外观隔离。需要套用已选风格包时用 `edit_timeline` 的 `set_style` 指定 `styleKitId`。下表是配色灵感，主题名与风格包 ID 分开使用。

| `presetId`       | 场景                       | `surfacePattern` | 背景 / 前景 / 强调          |
| ---------------- | -------------------------- | ---------------- | --------------------------- |
| `cyber_dark`     | 暗底代码、系统全景         | `dots`           | #0b101b / #f8fafc / #38bdf8 |
| `draft_paper`    | 纸稿手绘、科普             | `paper`          | #f7f3ea / #1c1917 / #d97706 |
| `blueprint`      | 工程蓝图、链路拆解         | `blueprint`      | #0d2542 / #e0f2fe / #38bdf8 |
| `review_light`   | 同尺度数据对比             | `grid`           | #f4f6f9 / #0f172a / #10b981 |
| `editorial_warm` | 论文精读、课程、竖屏短视频 | `clean`          | #fafaf7 / #18181b / #6366f1 |

## 字幕

- 背景变化大时检查最亮、最暗两帧，按需在字幕后加局部衬底。关键词用颜色、字重或停顿强调。
- 双语译文填在 `speak_narration` 同一句的 `secondaryText`。检查换行、读完所需时间和与画内文字的距离。

## 搭配参考

套用模板时参考下表。自己设计画面方案时，主题和底乐按方案与情绪选。

| 用途         | 主题             | 底乐 / 微音效              |
| ------------ | ---------------- | -------------------------- |
| 深空科技科普 | `cyber_dark`     | `cosmic_pad` / `ding`      |
| 纸稿知识讲解 | `draft_paper`    | `minimal_focus` / `swoosh` |
| 工程蓝图拆解 | `blueprint`      | `tech_pulse` / `type`      |
| 竖屏短视频   | `editorial_warm` | `documentary_bass` / `pop` |
