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

底乐按这部片子的情绪和节奏选，不按「科普」「教程」这类片种选。同样是讲原理，揭开反直觉的答案适合悬疑脉冲，拆一条流水线适合规律的电子节拍，讲宏大的系统适合舒缓的铺底，旁白很密时用留白多的铺底。用户给了自己的音乐时用 `assetId`，不再换内置底乐。

定好后在画面方案后面补一句：选哪款、因为这部片子是什么情绪。说不出理由时，回到片子的情绪重新选。

| 预设                  | 节拍    | 情绪与能量                     |
| --------------------- | ------- | ------------------------------ |
| `pulse_investigation` | 108 BPM | 悬疑、追问、层层揭开答案       |
| `editorial_groove`    | 116 BPM | 轻快、俏皮、生活小窍门         |
| `tech_pulse`          | 120 BPM | 规律推进、流水线、紧凑演示     |
| `documentary_bass`    | —       | 沉稳、纪实、重大转折前铺垫     |
| `minimal_focus`       | —       | 安静专注、旁白密集、口播与录屏 |
| `cosmic_pad`          | —       | 舒缓宏大、系统全景、深空纵深   |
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
