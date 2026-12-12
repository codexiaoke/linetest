# 底乐、音效与声画交错

## 一张音频包装卡

先确认旁白与画面切点。调用 `propose_auto_edit`（`kind: audio_package`）时填写 `summary`，再按需要组合底乐 `bgm`、微音效 `sfx` 和闪避设置 `audioMix`。

```json
{
  "kind": "audio_package",
  "summary": "铺设轻柔底乐并标记操作完成",
  "bgm": { "presetId": "minimal_focus", "loopToEnd": true, "gainDb": -16 },
  "sfx": [{ "sfxId": "check", "startTick": 180000, "gainDb": -12 }],
  "audioMix": { "duckingEnabled": true, "duckingGainDb": -12 }
}
```

底乐和音效可分别选 `trackId`，`startTick` 是全片刻度。初听时将闪避深度放在 -10 ~ -14 dB，确保低音量下每个字仍能听清；听到音乐在句间反复冒头，优先降低底乐轨的基准增益。宿主拒绝包装工具时，按报错原因修正参数再试；仍然做不到就如实告诉用户原因。已入轨音频的混音或增益用修改卡调整。

| 循环底乐与环境声   | 适配场景                         |
| ------------------ | -------------------------------- |
| `cosmic_pad`       | 系统全景、深空和空间纵深         |
| `tech_pulse`       | 技术流程、拆解和规律的操作       |
| `minimal_focus`    | 密集旁白、代码阅读或细节操作     |
| `documentary_bass` | 纪实、复盘或对比揭晓前的沉稳铺垫 |
| `coastal_breeze`   | 海边航拍、自驾或漫步，120 BPM    |
| `sunset_lofi`      | 海边日落、甜品或慢镜头，90 BPM   |
| `ocean_ambience`   | 海边空镜的潮汐环境声，无固定拍速 |

| 微音效   | 打点时机                   |
| -------- | -------------------------- |
| `pop`    | 单张证据卡、图标或贴纸出现 |
| `whoosh` | 大幅推拉或章节切换         |
| `ding`   | 答案或关键数字第一次揭晓   |
| `check`  | 采用、验证成功或状态完成   |
| `type`   | 一次关键代码步进或确认键   |
| `swoosh` | 荧光笔、下划线或花括号划入 |
| `stamp`  | 印章落下或最终断言         |
| `chime`  | 章节收束和片尾结论         |

每个信息节拍最多给一个显著音效，重复点击和连续文字步进留白。若提示音盖过人声，把瞬态挪进气口或把音效减弱。重播转场、句间与片尾，确认循环接缝听不出跳变。

## J-cut / L-cut

当下一幕音频能先交代动作时，用 J-cut 提前引入；需要上一句跨镜讲完时用 L-cut。转场的 `fromClipId`、`toClipId` 指向同一 `voice` 或 `audio` 轨上首尾相接、各自采用音频素材的两段。用 `audioOffsetTicks: -12000` 让后镜声音提前 0.2 秒，用 `audioOffsetTicks: 18000` 让前镜声音延后 0.3 秒。核对素材入点、尾部和时间轴余量；素材时长未知时只用已知取段内余量。零或省略沿用原切点，画面轨内嵌声流不参与此混音。
