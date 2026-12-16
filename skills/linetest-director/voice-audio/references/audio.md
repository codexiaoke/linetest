# 底乐、段落配乐、微音效与声画交错

## 1. 段落式配乐 + 事件微音效（推荐写法）

确认旁白与画面切点后，调用 `propose_auto_edit`（`kind: audio_package`，无需传 `audioTrackId` / `voiceTrackId`，宿主自动写入音频轨并按人声轨闪避）。支持用 `bgmSegments` 按情绪段落分段铺乐（与单段 `bgm` 互斥），段间留白即可做出反转前的静音停拍；也支持直接传用户作品里的音频素材 `assetId`（与 `presetId` 互斥）。

```json
{
  "kind": "audio_package",
  "summary": "分段铺设悬疑与律动配乐，反转前留停拍并挂关键微音效",
  "bgmSegments": [
    {
      "presetId": "pulse_investigation",
      "startTick": 0,
      "endTick": 1800000,
      "gainDb": -14,
      "fadeOutTicks": 18000
    },
    {
      "presetId": "editorial_groove",
      "startTick": 1830000,
      "endTick": 3600000,
      "gainDb": -15,
      "fadeInTicks": 12000,
      "fadeOutTicks": 18000
    },
    {
      "presetId": "pulse_investigation",
      "startTick": 3630000,
      "endTick": 5400000,
      "gainDb": -11,
      "fadeInTicks": 12000,
      "fadeOutTicks": 48000
    }
  ],
  "sfx": [
    { "sfxId": "impact", "startTick": 12000, "gainDb": -8 },
    { "sfxId": "bubble", "startTick": 180000, "gainDb": -10 },
    { "sfxId": "marker", "startTick": 1200000, "gainDb": -10 },
    { "sfxId": "riser", "startTick": 1770000, "gainDb": -10 },
    { "sfxId": "paper_flip", "startTick": 1830000, "gainDb": -10 },
    { "sfxId": "alert", "startTick": 3630000, "gainDb": -9 }
  ],
  "audioMix": { "duckingEnabled": true, "duckingGainDb": -12 }
}
```

- 简单单段铺底仍可用 `bgm: { presetId | assetId, loopToEnd, gainDb, fadeInTicks, fadeOutTicks }`。
- 初听闪避深度放 `-10 ~ -14 dB`；若句间音乐冒头太突兀，略降底乐 `gainDb` 或缩短停顿。
- 单卡最多 64 条 `sfx`；1 分钟科普建议落 8–18 个精准事件音效，瞬态尽量卡在画面变化瞬间或词间气口。

## 2. 内置底乐与环境声（9 款）

| 预设 ID               | 节拍    | 适配情绪与段落                                               |
| --------------------- | ------- | ------------------------------------------------------------ |
| `pulse_investigation` | 108 BPM | **悬疑推理脉冲**：反诈、风控、案件揭秘、深度调查的开场与高潮 |
| `editorial_groove`    | 116 BPM | **轻快杂志律动**：白板纸卡、生活反例、产品拆解与知识讲解     |
| `tech_pulse`          | 120 BPM | 技术流程、工程拆解与紧凑演示                                 |
| `documentary_bass`    | —       | 纪实、复盘或重大转折前的低沉铺垫                             |
| `minimal_focus`       | —       | 密集旁白、代码细读或冷静论证                                 |
| `cosmic_pad`          | —       | 系统全景、深空科幻与宏大纵深                                 |
| `coastal_breeze`      | 120 BPM | 海边航拍、旅行 Vlog 轻快踩点                                 |
| `sunset_lofi`         | 90 BPM  | 日落、咖啡甜品、慢镜头抒情                                   |
| `ocean_ambience`      | —       | 海浪潮汐氛围声，无固定拍速                                   |

## 3. 内置拟物微音效（17 种）

| 预设 ID      | 听感与打点时机                                                      |
| ------------ | ------------------------------------------------------------------- |
| `impact`     | **低音冲击**：开场 3 秒钩子、巨型数字砸屏、重大结论或转折点         |
| `riser`      | **悬念上扬**（约 0.95s）：高潮或反转前聚能，尾部紧接切幕或 `impact` |
| `alert`      | **风控警报**：异常节点爆红、风险提示、错误高亮                      |
| `marker`     | **粗头荧光笔**：文档/论文/法条纸面荧光笔刷出重点                    |
| `paper_flip` | **纸卡翻动**：白板纸卡飞入、翻页、档案切换、让位对比                |
| `bubble`     | **消息气泡**：微信/短信聊天弹窗、手机通知弹入                       |
| `shutter`    | **快门定格**：证据截图定格、回放卡切入                              |
| `glitch`     | **数字故障**：黑客、加密、CRT 屏幕、系统故障切换                    |
| `whoosh`     | **切场风声**：大幅镜头推拉（嵌套拉远/聚焦）或章节切换               |
| `click`      | **鼠标点击**：鼠标选框、按钮点击、软件界面操作                      |
| `pop`        | **弹出气泡**：轻量贴纸、拍立得便签、图标弹入                        |
| `ding`       | **灵光叮声**：灵感揭晓、关键数据第一次点亮                          |
| `check`      | **任务打勾**：订单核对成功、验证通过、状态确认                      |
| `type`       | **轻快敲键**：关键代码步进、终端输入确认                            |
| `swoosh`     | **轻扫划过**：细下划线、花括号、轻量标注绘入                        |
| `stamp`      | **印章落印**：最终定锤、红章盖下                                    |
| `chime`      | **收尾和弦**：章节收束与片尾总结                                    |

## 4. J-cut / L-cut

当下一幕音频能先交代动作时，用 J-cut 提前引入；需要上一句跨镜讲完时用 L-cut。转场的 `fromClipId`、`toClipId` 指向同一 `voice` 或 `audio` 轨上首尾相接、各自采用音频素材的两段。用 `audioOffsetTicks: -12000` 让后镜声音提前 0.2 秒，用 `audioOffsetTicks: 18000` 让前镜声音延后 0.3 秒。核对素材入点、尾部和时间轴余量；零或省略沿用原切点，画面轨内嵌声流不参与此混音。
