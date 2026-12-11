# 特效与转场

特效和转场都用 `propose_timeline_edit` 提交（`add_effect`、`update_effect`、`remove_effect`、`add_transition` 等命令）。特效的 `range` 是相对宿主片段起点的整数 tick，`region` 是归一化区域。需要跟词或对象时加 `anchor` 或 `targetElementId`。

- `zoom` 带 `scale`，`focus` 带 `dim`。两者可用 `enterFraction` 与 `exitFraction` 指定进出比例（各 0–0.5），中段保持。`zoom` 的 `easing` 可选 `smooth`、`snappy`、`linear`。
- `annotation` 的 `shape` 可用 `circle`、`underline`、`leader`、`highlighter`、`brace`、`stamp`。引线、花括号、印章可带 1–32 字 `label`。缺省颜色沿用成片强调色，`color` 可传 #RRGGBB 或 #RRGGBBAA。
- `color_grade` 电影调色：`preset` 可选 `coastal_film`（清透青蓝与暖金高光）、`golden_hour`（琥珀橙金暖调）、`fuji_fresh`（柔和低对比青绿）、`cinematic_teal`（胶片反差与青橙分离）、`night_glow`（偏冷夜色与通透高光）；`intensity` 为 0–1，另可用 `exposure`、`contrast`、`saturation`、`temperature`、`vignette` 在预设上微调。同一段落的镜头用同一个预设。
- `privacy` 用 `blur` 或 `mask` 遮盖敏感区域。 `cursor` 用 `smoothing` 与 `showClicks` 呈现点击轨迹。 `gain` 用 `gainDb` 及可选的 `fadeInTicks`、`fadeOutTicks` 控制音量。
- 转场用 `fromClipId`、`toClipId`、`durationTicks` 指定相邻片段与时长。选 `cut`、`fade`、`push`、`slide`、`wipe`、`semantic_morph`、`zoom_dissolve`、`dip_black`、`dip_white`。推进、滑入、擦除的 `direction` 可用 `left`、`right`、`up`、`down`；语义变形用同一 `morphId` 匹配两幕中的同一对象。
- 连续操作优先硬切，叠化用于时间流逝或柔和交接，章节切换才考虑过黑或过白。声画交错与音效见 `voice-audio` 技能，画面代码见 `custom-scene` 技能。
