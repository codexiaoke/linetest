---
name: ui-replica
description: 当用户要演示软件、网页或手机 App 操作，用截图复刻界面，或让录屏与可修改的界面混排时读。
---

# 让观众跟得上操作

用 `inspect_media` 看截图或录屏，核对入口、按钮原文、状态变化和结果。录屏足够清晰时可直接剪，见 `screen-capture`。需要推近读字、改语言或重演交互时，用 `write_scene` 的 `html` 画面。演示真实存在的产品时（包括用户自己的软件），界面要照截图或录屏做，布局、按钮原文、配色和标志都要对得上。手里没有就先用 `ask_user` 的 `pick_files` 请用户选截图或录屏，拿到之前不要自己设计一套界面代替它，标上「模拟演示」也不行。只有用户明确要概念界面或虚构的产品时，才自己设计，并标注模拟演示。保护账号、通知和个人信息。

## 画面怎么搭

- 根据 `ctx.width`、`ctx.height`、素材比例与观众需要读的内容决定取景。可以只看操作区域，也可以让手机、浏览器窗口与讲解并列。标题和返回按钮留出各自空间，结果避开字幕。
- 用 `ctx.asset(assetId, { inSec, outSec })` 将录屏放入圆角窗口，阴影、透视、磨砂、裁切和光标反馈可以同帧变化。截图用 `<img>`。原片已有光标时先看是否需要另外绘制。内嵌方法见 `custom-scene`。
- `renderFrame(ctx)` 返回 `{ html, css, camera, highlights, pointerStyle }`，只需提供 `html` 即可起步。可改文案放进 `props`，嵌入标记前转义特殊字符。用 `progress` 或 `timeSec` 计算运动，读字时让镜头停稳。

## 点击、滚动与取景

- 给按钮或稳定的外框标 `data-lt-id="save"`。`pointerPath(ctx)` 返回整段光标轨迹，例如 `[{ at: 0, x: 0.2, y: 0.6 }, { at: 1, target: "save", click: true }]`。`at` 是片段内秒数，触控演示可用 `pointerStyle: "touch"`。
- 让观众先找到目标，再看到按下、松开和结果。`ctx.ui.pressed("save")` 是按下态，`ctx.ui.since("save")` 是点击后经过的秒数，未点时为 -1。用它驱动反馈，避免按钮未点就改变。点按音效先听宿主已配的声音。
- 长列表用 `ctx.ui.scrollTo("list", "save", { at, duration, align })`，给定高容器和目标标 ID，容器内用一层包住内容，滚到位后点击。
- `camera: { target: "save", padding: 0.1 }` 可对准元素，或用归一化 `{ x, y, zoom }`。按钮和结果需要同时出现时对准它们的共同容器。内置 `highlights` 支持 `glow` 和 `sweep`，也可按题材自绘标注。

用 `preview_canvas` 抽查按下前后、滚动到位、读字与结果帧，再连看小样。按实际画面处理截字、遮挡或镜头外目标。`recipes.md` 有开关、搜索与手机示例，可换布局、文案和节奏。
