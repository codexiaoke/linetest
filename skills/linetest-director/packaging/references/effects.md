# 特效与转场

特效和转场都用 `propose_timeline_edit` 提交（`add_effect`、`add_transition` 等）。字段以工具 Schema 报错为准。

## 特效

- 每个特效有 `id`、`kind`、`range`；`range` 是相对宿主片段起点的整数 tick。
- `kind`：`color_grade`、`zoom`、`focus`、`annotation`、`privacy`、`cursor`、`gain`。慢推、缓推都是 `zoom`。
- `zoom`、`focus`、`annotation`、`privacy` 必须带 `region`（0–1 画幅比例，不超出画幅）；要跟词或对象走时加 `anchor` 或 `targetElementId`。
- `zoom` 带 `scale`（常用 1.25–1.6），`focus` 带 `dim`；`enterFraction` / `exitFraction` 控制进出，`exitFraction: 0` 表示推近后保持。
- `annotation` 的 `shape`：`circle`、`underline`、`leader`、`highlighter`、`brace`、`stamp`。
- `color_grade` 的 `preset`：`coastal_film`、`golden_hour`、`fuji_fresh`、`cinematic_teal`、`night_glow`，`intensity` 0–1；同一段落用同一个预设。
- `privacy` 用 `blur` 或 `mask`；`cursor` 用 `smoothing`、`showClicks`；`gain` 用 `gainDb`。

缓推近示例（片段内第 1–4 秒，推近画面中央偏右的主体）：

```json
{
  "type": "add_effect",
  "clipId": "clip-01",
  "effect": {
    "id": "clip-01-zoom",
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

## 转场（语义与时长的唯一来源）

转场用 `fromClipId`、`toClipId`、`durationTicks` 指定。多幕成片的相邻幕都要挂转场，按内容交替选型：

| 转场            | 适用                                                 |
| --------------- | ---------------------------------------------------- |
| `whip_pan`      | 同一空间内横向或纵向移位；沿相同运动方向连接两次摇镜 |
| `zoom_through`  | 钻进细节或案例；`direction: 'down'` 表示拉远回宏观   |
| `blur_dissolve` | 机制或情绪转折、焦外合焦                             |
| `fade`          | 段落收束、时间流逝                                   |

其余可选：`cut`、`push`、`slide`、`wipe`、`semantic_morph`（用同一 `morphId` 匹配对象）、`zoom_dissolve`、`dip_black`、`dip_white`、`light_leak`（暖光漏光）、`film_flash`（音乐重拍或快门处）。

- **统一时长 0.38–0.45 秒**（约 23,000–27,000 ticks）；转场时长不超过前后两段中较短一段。
- **垫音提前量 0.15 秒**：在切点前 0.15 秒放一条轻 `whoosh` 或 `paper_flip`，让声音峰值落在转场最快的瞬间。
- **衔接节拍**：幕尾最后约 0.4 秒顺着转场方向离场，次幕 `t=0` 主体已满画呈现，并在 0–0.35 秒同向落稳。
