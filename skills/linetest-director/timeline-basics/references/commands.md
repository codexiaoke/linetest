# propose_timeline_edit 命令格式

`commands` 是命令数组，每项用 `type` 区分。时间都是整数 tick（60,000 = 1 秒），ID 必须取自 `get_work_outline`，或者是你在同一张卡里新建的 ID。参数填错时，宿主会返回具体到字段的中文错误，按错误修正即可。

## 片段

| `type`                                     | 字段                                             | 说明                                                                         |
| ------------------------------------------ | ------------------------------------------------ | ---------------------------------------------------------------------------- |
| `add_clip`                                 | `trackId`、`clip`                                | 新建片段，`clip` 结构见下方示例                                              |
| `remove_clip`                              | `clipId`                                         | 删除片段；主画面轨后面的片段自动补位                                         |
| `move_clip`                                | `clipId`、`trackId`、`startTick`                 | 移动到某条轨道的某个时刻                                                     |
| `trim_clip`                                | `clipId`、`range`                                | 裁剪源内容。整句移动请用 `move_clip`，口播超时先压稿重配。                   |
| `split_clip`                               | `clipId`、`atTick`、`newClipId`                  | 在全片时刻 `atTick` 切成两段，后半段用 `newClipId`                           |
| `add_take` / `switch_take` / `remove_take` | `clipId`，`take` 或 `takeId`                     | 新增、切换、删除候选                                                         |
| `edit_take`                                | `clipId`、`takeId`、`text`，可选 `secondaryText` | 原地改旁白或字幕的正文、副文（改错字），见下方“原地改字”                     |
| `set_anchor`                               | `clipId`、`anchor`                               | 把片段挂靠到词或节点：`{ targetClipId, cueId, offsetTicks }`，传 `null` 取消 |
| `set_transform`                            | `clipId`、`aspectRatio`、`transform`             | 设置某个画幅下的位置，见下方                                                 |
| `set_media_playback`                       | `clipId`、`takeId`、`playback`                   | 变速、倒放、循环，或定格到某一帧                                             |
| `update_primitive`                         | `clipId`、`takeId`、`object`                     | 替换原语画面里的一个对象（按 `object.id` 对应）                              |

## 特效与转场

| `type`                                 | 字段                 |
| -------------------------------------- | -------------------- |
| `add_effect` / `update_effect`         | `clipId`、`effect`   |
| `remove_effect`                        | `clipId`、`effectId` |
| `add_transition` / `update_transition` | `transition`         |
| `remove_transition`                    | `transitionId`       |

`effect` 与 `transition` 的字段见 `packaging` 技能的 `effects.md`。

## 作品与轨道

| `type`                                 | 字段                                                                                                         |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `add_track`                            | `track: { id, kind, title }`，可选插入位置 `index`；`kind` 为 `main` / `overlay` / `cue` / `voice` / `audio` |
| `remove_track`                         | `trackId`：只能删空轨道，至少保留一条主画面轨                                                                |
| `set_aspect_ratio`                     | `aspectRatio`：`16:9` 或 `9:16`                                                                              |
| `set_cut`                              | `cut: { id, title, segments, aspectRatio? }`：新建或整份替换精华版剪辑清单，见 `review` 技能“精华版”         |
| `remove_cut`                           | `cutId`：删除一份精华版                                                                                      |
| `set_variable`                         | `variable: { id, label, value }`：新建或修改一份作品数据，见下方“一处改，处处改”                             |
| `remove_variable`                      | `variableId`：删除一份作品数据，仍有画面引用它时会被拒绝                                                     |
| `set_visual_theme`                     | `visualTheme`，见 `packaging` 技能的 `themes.md`                                                             |
| `set_track_audio`                      | `trackId`，可选 `muted`、`solo`、`gainDb`（-48 到 12）                                                       |
| `set_audio_mix`                        | `audioMix: { duckingEnabled, duckingGainDb }`                                                                |
| `set_pronunciation_dict`               | `rules`：完整的读音规则列表 `{ id, term, reading, caseSensitive? }`                                          |
| `add_annotation` / `update_annotation` | `annotation: { id, atTick, text, status, clipId?, region?, durationTicks? }`，标为已处理时原样保留其他字段   |

## 片段结构（`add_clip` 的 `clip`）

```json
{
  "type": "add_clip",
  "trackId": "main",
  "clip": {
    "id": "beach-01",
    "title": "海边脚步",
    "range": { "startTick": 0, "endTick": 180000 },
    "takes": [
      {
        "id": "beach-01-a",
        "label": "原片",
        "payload": {
          "kind": "media",
          "assetId": "asset-beach",
          "sourceRange": { "startTick": 120000, "endTick": 300000 }
        }
      }
    ],
    "activeTakeId": "beach-01-a"
  }
}
```

- `range` 是片段在时间轴上的位置，`sourceRange` 是取素材里的哪一段，两者时长应一致（变速除外）。`payload.kind` 可以是 `media`（素材，可选 `stream: "audio"` 只取声音）、`primitive_scene`（见 `packaging` 技能的 `primitives.md`）、`custom_scene`（一般用 `propose_custom_scene` 提交）、`narration`（`{ kind, text, words: [] }`，正文可写 `**关键词**`，双语写 `secondaryText`）。
- 不要设置 `locks` 和素材授权状态，这两项只能由用户操作。

## 原地改字（`edit_take`）

- 用来改错别字、改说法，不新建候选。`secondaryText` 不写则保留原副文，写空字符串清除副文。
- 没改到的词保留原时间和挂靠。改字后配音对不上时看 `audioWarnings`，告诉用户这一句需重新配；删掉的词挂着别的元素时看 `anchorWarnings`，必要时同卡重新挂靠。
- 提卡后被别的修改改过会要求重新制卡，重新读片段后基于最新文字再提。受锁保护的候选不能改，不能删用户录的口播。

## 一处改，处处改（作品数据）

价格、型号、人名、关键数字等在片中出现两次以上的信息存成作品数据，各画面引用它，改一次全部更新；只出现一次的不必绑定。

- 先建：`{"type":"set_variable","variable":{"id":"price","label":"售价","value":199}}`。`value` 是文字或数字（价格、参数用数字）。
- 再引用：在模板 `props` 或原语对象的文字、数值字段里用 `{"$var":"price"}` 代替整个值，例如 `overlay_price_tag` 的 `"price": {"$var":"price"}`。建变量和引用可放同一张卡，建在前面。
- 只能整字段替换，单位与货币另有字段；位置、方向、颜色、开关、ID 和旁白字幕正文不能绑定。
- 改值：再提一次同 `id` 的 `set_variable`，卡片会说明影响了哪几处；新值不合法时按点名的片段和字段调整。引用在定稿锁内会整卡被拦，先问用户是否解锁。
- `get_work_outline` 的 `variables` 列出数据与引用片段；`inspect_clip` 的 `props` 保留 `$var`，`resolvedProps` / `resolvedObjects` 是代入值。
- 删除前先把所有引用改回字面量或删掉画面，再 `remove_variable`。数据被别的卡改过会要求重新制卡。
- 内置模板的 `props` 要改动或加绑定时用 `propose_scene` 重新出，不在时间轴命令里手写模板候选。撤销改值卡后所有引用恢复旧值。

## 撤销已接受的修改

- 用户说“刚才那步撤回去”，用 `withdraw_change_card` 传已接受卡的 ID 和原因，生成待审撤销卡（`undoOfCardId` 指向原卡），接受后才生效；之前只说“已提交撤销，等你确认”。
- 之后的卡改过同一轨道或素材时原卡不能单独撤销，按工具点名从最新开始撤，或直接提新卡改回去。撤销只在本次打开期间有效，重开后旧卡不能再撤销；撤销卡本身不能再撤销，用户也可点卡上的“撤销这张修改”。

## 视频原声（`media` 的 `sourceAudio`）

- 视频放上时间轴默认带原声，无需字段；宿主把原声与画面绑在一起，取段相同，裁切、拆分、移动同步。
- 不要原声时在 `payload` 写 `"sourceAudio": { "mode": "off" }`，只写 `mode`，不填 `assetId`。已在时间轴上的视频用 `add_take` 加取段相同、只改 `sourceAudio` 的候选，再 `switch_take`；开原声写 `{ "mode": "on" }`。
- 变速（非 1 倍）、倒放、定格和循环没有原声。`originalAudioWarnings` 列出未带原声的视频和原因，如实转告用户。

## 录屏点击推近（`media` 的 `autoZoom`）

- `add_clip` 新建录屏片段时宿主按点击记录自动补推近，`autoZoomClicks` 是补上的处数；不要自动推近就在采用的候选 `payload` 写 `"autoZoom": false`（只在新建片段时有效）。`add_take` 不能写 `autoZoom` 也不会自动推近（`autoZoomSkipped: "existing_clip"`），定格和循环同样不补。

## 位置（`set_transform` 的 `transform`）

`{ x, y, width, height, rotationDegrees, opacity, blendMode, fit }`。位置和宽高按画幅比例表示，`0, 0, 1, 1` 即铺满全屏。`fit` 为 `contain` / `cover` / `blur_background`，`blendMode` 通常用 `normal`。竖屏单独调整时传 `aspectRatio: "9:16"`，不会影响横屏。
