# 用秒编排

`edit_timeline` 接收 `{ summary?, ops: [...] }`。例如从访谈原片取一句完整的话，在它开始后约一秒叠入静音特写。假设作品从零开始，把示例 ID 和秒数换成 `inspect_media` 返回的素材与选段。

```json
{
  "summary": "保留讲述声，切入手部特写",
  "ops": [
    {
      "op": "place_media",
      "assetId": "interview",
      "inSec": 8.2,
      "outSec": 13.7,
      "keepAudio": true
    },
    {
      "op": "place_media",
      "assetId": "detail",
      "track": "overlay",
      "inSec": 2,
      "outSec": 4.5,
      "atSec": 1,
      "keepAudio": false
    }
  ]
}
```

- `place_media` 可带 `zoom: { scale: 1.12, target: "face" }` 或选择 `"subject"`，按素材构图对焦。静态图片用 `durationSec` 定停留时间，默认 `ken_burns` 沿焦点缓推。
- 新镜可带 `colorGrade` 或 `transitionIn`，过渡由宿主配对同轨前镜。跨镜声音与切点音效见 `packaging` 的 `effects.md`。
- `update_clip` 修改现有片段，挪动片段位置也用它的 `atSec`，没有单独的移动操作。`split_clip` 拆段，`remove_clip` 删除。要让后续前移闭合空档时用 `ripple: true`，再查旁白和叠层是否仍对得上。按台词精修时，用 update_clip 改入出点并加 ripple: true，后面的片段会自动跟上。
- `set_style` 按需设置作品标题 `title`、画幅、`styleKitId`、整片 `colorGrade` 或 `defaultTransition`。检查自动跳过的定稿片段与相邻镜头。
- `set_audio` 把 `bgm`、`sfx: [{ sfxId, atSec }]`、`ducking: true` 放在同一项里，见 `voice-audio` 的 `audio.md`。
