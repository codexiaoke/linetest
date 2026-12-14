# 特效与转场

特效和转场都用 `propose_timeline_edit` 提交（`add_effect`、`update_effect`、`remove_effect`、`add_transition` 等命令）。

- 每个特效都要有 `id`、`kind`、`range`。`range` 是相对**宿主片段起点**的整数 tick `{ startTick, endTick }`，不是全片时间。
- `zoom`、`focus`、`annotation`、`privacy` 必须带 `region`：`{ x, y, width, height }`，都是 0–1 的画幅比例，且 `x + width ≤ 1`、`y + height ≤ 1`，超出画幅会被拒绝。
- `kind` 只有这几种：`color_grade`、`zoom`、`focus`、`annotation`、`privacy`、`cursor`、`gain`。慢推、缓推都是 `zoom`。
- 需要跟词或对象走时加 `anchor` 或 `targetElementId`。

缓推近示例（片段内第 1–4 秒，推近画面中央偏右的产品）：

```json
{
  "type": "add_effect",
  "clipId": "watch-01",
  "effect": {
    "id": "watch-01-zoom",
    "kind": "zoom",
    "range": { "startTick": 60000, "endTick": 240000 },
    "region": { "x": 0.35, "y": 0.2, "width": 0.5, "height": 0.5 },
    "scale": 1.25,
    "enterFraction": 0.3,
    "exitFraction": 0,
    "easing": "smooth"
  }
}
```

`exitFraction: 0` 表示推近后保持到特效结束，适合产品片的缓推。

## 各种特效

- `zoom` 带 `scale`，`focus` 带 `dim`。两者可用 `enterFraction` 与 `exitFraction` 指定进出比例（各 0–0.5），中段保持。`zoom` 的 `easing` 可选 `smooth`、`snappy`、`linear`。
- `annotation` 的 `shape` 可用 `circle`、`underline`、`leader`、`highlighter`、`brace`、`stamp`。引线、花括号、印章可带 1–32 字 `label`。缺省颜色沿用成片强调色，`color` 可传 #RRGGBB 或 #RRGGBBAA。
- `color_grade` 电影调色：`preset` 可选 `coastal_film`（清透青蓝与暖金高光）、`golden_hour`（琥珀橙金暖调）、`fuji_fresh`（柔和低对比青绿）、`cinematic_teal`（胶片反差与青橙分离）、`night_glow`（偏冷夜色与通透高光）；`intensity` 为 0–1，另可用 `exposure`、`contrast`、`saturation`、`temperature`、`vignette` 在预设上微调。同一段落的镜头用同一个预设。
- `privacy` 用 `blur` 或 `mask` 遮盖敏感区域。 `cursor` 用 `smoothing` 与 `showClicks` 呈现点击轨迹。 `gain` 用 `gainDb` 及可选的 `fadeInTicks`、`fadeOutTicks` 控制音量。
- 转场用 `fromClipId`、`toClipId`、`durationTicks` 指定相邻片段与时长。选 `cut`、`fade`、`push`、`slide`、`wipe`、`semantic_morph`、`zoom_dissolve`、`zoom_through`（同向穿屏推进，传 `direction: 'down'` 或 `'right'` 为拉远穿出）、`dip_black`、`dip_white`、`light_leak`、`whip_pan`、`blur_dissolve`、`film_flash`。推进、滑入、甩镜、擦除的 `direction` 可用 `left`、`right`、`up`、`down`；语义变形用同一 `morphId` 匹配两幕中的同一对象。
- 多幕科普/讲解避免全片 0 转场裸硬切：桌面推进用 `whip_pan`（`22000–25000 ticks`）、深入举例/真实案例用 `zoom_through`（`24000–28000 ticks`）、情绪或机制转折用 `blur_dissolve`（`24000–28000 ticks`），配合切点前 `0.14s` 的 `whoosh`/`paper_flip` 垫音最丝滑。声画交错与音效见 `voice-audio` 技能，画面代码见 `custom-scene` 技能。

## 海边与旅行 Vlog 转场

| 切点                                 | 转场                          | 建议时长                |
| ------------------------------------ | ----------------------------- | ----------------------- |
| 逆光海面接落日，暖色漏光顺势扫过     | `light_leak` 胶片漏光         | 30,000 ticks（0.5 秒）  |
| 沿相同运动方向连接两次摇镜           | `whip_pan` 甩镜模糊，缺省向左 | 21,000 ticks（0.35 秒） |
| 从近处浪花切到远景，让下一镜逐渐合焦 | `blur_dissolve` 虚化溶解      | 30,000 ticks（0.5 秒）  |
| 音乐重拍或拍照动作处短促换镜         | `film_flash` 快门闪光         | 18,000 ticks（0.3 秒）  |

转场时长最多取前后两段中较短一段的时长。
