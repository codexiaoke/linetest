# propose_timeline_edit 命令格式

`commands` 是命令数组，每项用 `type` 区分。时间都是整数 tick（60,000 = 1 秒），ID 必须取自 `get_work_outline`，或者是你在同一张卡里新建的 ID。参数填错时，宿主会返回具体到字段的中文错误，按错误修正即可。

## 片段

| `type`                                     | 字段                                             | 说明                                                                         |
| ------------------------------------------ | ------------------------------------------------ | ---------------------------------------------------------------------------- |
| `add_clip`                                 | `trackId`、`clip`                                | 新建片段，`clip` 结构见下方示例                                              |
| `remove_clip`                              | `clipId`                                         | 删除片段；主画面轨后面的片段自动补位                                         |
| `move_clip`                                | `clipId`、`trackId`、`startTick`                 | 移动到某条轨道的某个时刻                                                     |
| `trim_clip`                                | `clipId`、`range`                                | 改片段在时间轴上的范围 `{ startTick, endTick }`                              |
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
| `add_annotation` / `update_annotation` | `annotation: { id, atTick, text, status, clipId?, region? }`                                                 |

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

- `range` 是片段在时间轴上的位置；`sourceRange` 是取素材里的哪一段，两者时长应当一致（变速除外）。
- `payload.kind` 可以是：
  - `media`：素材，可选 `stream: "audio"` 只取声音；
  - `primitive_scene`：原语画面，结构见 `packaging` 技能的 `primitives.md`；
  - `custom_scene`：自定义画面，一般用 `propose_custom_scene` 提交，不要手写；
  - `narration`：旁白，`{ kind, text, words: [] }`，正文里可写 `**关键词**`，双语字幕写在 `secondaryText`。
- 不要设置 `locks` 和素材授权状态，这两项只能由用户操作。

## 原地改字（`edit_take`）

- 用来改错别字、改说法，不新建候选。`secondaryText` 不写就保留原副文，写空字符串清除副文。
- 没改到的词保留原来的时间和挂靠。改字后已有配音对不上时，结果里的 `audioWarnings` 会提示，原录音仍在素材库，告诉用户需要重新配这一句。
- 删掉的词上挂着别的元素（关键词卡、要点等）时，结果里的 `anchorWarnings` 会列出这些片段，接受后它们会失去挂靠。提卡前先想清楚，必要时同卡重新挂靠。
- 提卡后、用户接受前，这段文字又被别的修改改过，接受时会被拦下，要求重新制卡。这时重新读片段，基于最新文字再提。
- 受定稿锁保护的候选不能改；不能删除用户录的口播。

## 一处改，处处改（作品数据）

价格、型号、人名、关键数字这类在片中**出现两次以上**的信息，存成一份作品数据，各个画面引用它。以后改一次，所有引用处一起更新。只出现一次的不必绑定。

- 先建：`{"type":"set_variable","variable":{"id":"price","label":"售价","value":199}}`。`label` 是给用户看的名字，`value` 是文字或数字（价格、参数值用数字）。
- 再引用：在模板 `props` 或原语对象的文字、数值字段里，用 `{"$var":"price"}` 代替整个值，例如 `overlay_price_tag` 的 `"price": {"$var":"price"}`。建变量和加引用可以放在同一张卡里，建在前面。
- 只能整字段替换，不能写进句子中间（不支持“售价 {price} 元”）。单位、货币另有字段（`unit`、`currency`），分开写。位置、方向、颜色、开关、ID 这类字段不能绑定；旁白和字幕正文也不能绑定，改了会和配音对不上。
- 改值：再提一次同 `id` 的 `set_variable`。卡片会写“把「售价」改成 199，影响 3 处：……”，告诉用户影响了哪几处。新值放进任何一处不合法（比如超字数、价格字段收到文字）时，提卡会被拦下并点名片段和字段，按提示调整。
- 任何一处引用在定稿锁内，改值卡会整卡被拦并点名片段，先问用户要不要解锁那段（解锁只能用户自己操作）。
- `get_work_outline` 的 `variables` 列出每份数据和引用它的片段；`inspect_clip` 里候选的 `props` 保留 `$var`，`resolvedProps` / `resolvedObjects` 是代入后的值。
- 删除：先把所有引用改回字面量或删掉那些画面，再 `remove_variable`。
- 提卡后这份数据被别的卡改过或删了重建，接受时会被拦下，提示重新制卡：先 `get_work_outline` 读最新的 `variables`，再基于当前值重提。
- 内置模板的 `props` 要改动或加绑定时，用 `propose_scene` 重新出这个模板，不要在 `propose_timeline_edit` 里手写模板候选；宿主会核对模板源码，对不上会拒绝并提示用 `propose_scene` 重新生成。
- 撤销改值卡后所有引用处恢复旧值；之后又有卡改了同一份数据或新加了引用时，要先撤销那些卡。

## 撤销已接受的修改

- 用户说“刚才那步撤回去”“改回来”，用 `withdraw_change_card` 传那张已接受卡的 ID 和原因。工具会生成一张待审的撤销卡（结果 `status: "pending"`，`undoOfCardId` 指向原卡），用户接受后才真正撤销。在那之前只能说“已提交撤销，等你确认”。
- 之后接受的修改卡改过同一条轨道、同一批素材时，原卡不能单独撤销，工具会点名要先撤销哪几张。按顺序从最新的开始撤，或者直接提一张新的修改卡改回去，先问用户想要哪种。
- 撤销只在这次打开作品期间有效；作品关掉重开后，旧卡不能再撤销，需要改回去就提新的修改卡。
- 撤销会让某个精华版超出作品时长时，撤销会被拦下并点名那份精华版和相关的卡：先撤销提示里的卡，或先提 `set_cut` 调整剪辑清单。
- 撤销卡本身不能再撤销。用户也可以直接点修改卡上的“撤销这张修改”按钮。

## 视频原声（`media` 的 `sourceAudio`）

- 视频放上时间轴默认带原声，不用写任何字段。宿主会抽出原声和画面绑在一起，取段相同，裁切、拆分、移动都同步。
- 不要原声时，在 `payload` 里写 `"sourceAudio": { "mode": "off" }`。只写 `mode`，不要填 `assetId`，原声由宿主绑定，填了会被拒绝。
- 已经在时间轴上的视频要开或关原声：用 `add_take` 加一个取段相同、只改 `sourceAudio` 的候选，再用 `switch_take` 切过去。开原声写 `{ "mode": "on" }`。
- 变速（不是 1 倍）、倒放、定格和循环播放的视频没有原声。
- 工具结果里的 `originalAudioWarnings` 列出没能带上原声的视频和原因（没有音轨、解码失败等），要如实转告用户。

## 录屏点击推近（`media` 的 `autoZoom`）

- 用 `add_clip` 新建录屏片段时，宿主按点击记录自动补推近，结果里 `autoZoomClicks` 是补上的处数。不要自动推近就在采用的候选 `payload` 里写 `"autoZoom": false`。这个字段只在新建片段时有效，不会存进作品。
- `add_take` 不能写 `autoZoom`，也不会自动推近（结果里 `autoZoomSkipped: "existing_clip"`）。定格和循环播放的片段同样不补。

## 位置（`set_transform` 的 `transform`）

`{ x, y, width, height, rotationDegrees, opacity, blendMode, fit }`。位置和宽高按画幅比例表示，`0, 0, 1, 1` 即铺满全屏。`fit` 为 `contain` / `cover` / `blur_background`，`blendMode` 通常用 `normal`。竖屏单独调整时传 `aspectRatio: "9:16"`，不会影响横屏。
