# 配乐、闪避与音效

旁白和镜头定下来后，用 `edit_timeline` 的 `set_audio` 在同一项里安排 `bgm`、`sfx: [{ sfxId, atSec }]` 与 `ducking: true`。`atSec` 按作品秒数指定落点。转场自带音效时无需再放同一声。

用现场声音交代环境。下一幕声音先进入是 J-cut，上句跨到新画面收尾是 L-cut，写法见 `packaging` 的 `effects.md`。听人声起落时底乐是否抢字或突然冒头，必要时减少叠音，保留自然停顿。

## 底乐的音量与淡入淡出

底乐的音量和淡入淡出都写在 `set_audio.bgm` 里：`gainDb` 管音量，`fadeInSec` 和 `fadeOutSec` 管淡入淡出。第一次铺底乐时，把这些字段和 `presetId` 或 `assetId` 一起写。

已有底乐、只想改音量或淡入淡出时，再发一次 `set_audio`，只写要改的字段，不要带 `presetId` 或 `assetId`，否则会再叠一条音乐。也不要对底乐片段用 `update_clip`。

```json
{ "op": "set_audio", "bgm": { "fadeOutSec": 2.5 } }
```

要换一首曲子，先用 `bgm: null` 清掉旧底乐，再在下一项写新的 `presetId`。

## 内置底乐（9 款）

| 预设                  | 节拍    | 适配                           |
| --------------------- | ------- | ------------------------------ |
| `pulse_investigation` | 108 BPM | 悬疑、调查、案件揭秘           |
| `editorial_groove`    | 116 BPM | 轻快杂志感、白板纸卡、知识讲解 |
| `tech_pulse`          | 120 BPM | 技术流程、产品片、紧凑演示     |
| `documentary_bass`    | —       | 纪实、复盘、重大转折前铺垫     |
| `minimal_focus`       | —       | 密集旁白、代码细读、口播与录屏 |
| `cosmic_pad`          | —       | 系统全景、深空、宏大纵深       |
| `coastal_breeze`      | 120 BPM | 海边航拍、旅行踩点             |
| `sunset_lofi`         | 90 BPM  | 日落、咖啡甜品、慢镜头         |
| `ocean_ambience`      | —       | 海浪氛围声                     |

## 内置音效（200 种）

用 `inspect_work` 的 `sfxQuery` 按动作、环境或情绪找声音。可用「操作、转场、电影、科技、趣味、生活、环境」中的一个分类，也可用「脚步」「海浪」「转场 轻」「实录 鸟」等关键词，空格表示同时满足。每次最多返回 35 条。没有命中就换短词。按 `soundEffects` 中的用途、强度、来源和时长选择，使用返回的 `sfxId`。

- 环境声、连续动作默认从 `atSec` 开始播放一次，如山间流水 `stream`、木地板脚步 `steps_wood`、键盘打字 `typing`。留意尾音和对白，必要时用 `gainDb` 压低。
- 需要卡点时加 `align: "peak"`，让最强的一拍对准 `atSec`。宿主按各自的 `peakSec` 提前起音，片头前的部分自动裁掉。不要再手动提前。比如数字停住用 `counter`、穿过画面用 `flythrough`、片名砸下用 `title_slam`、瓷器碰响用 `bowl`。
- 只给有意义的动作留重音。例子里先铺水声，再让茶碗在第 5 秒碰响。

```json
{
  "op": "set_audio",
  "sfx": [
    { "sfxId": "stream", "atSec": 0, "gainDb": -6 },
    { "sfxId": "bowl", "atSec": 5, "align": "peak" }
  ]
}
```
