# 配乐、闪避与微音效（数值唯一来源）

旁白与画面切点稳定后，用 `propose_auto_edit`（`kind: audio_package`）一次铺好；宿主自动写入音频轨并按人声轨闪避。

## 统一口径

| 项目                     | 取值                                     |
| ------------------------ | ---------------------------------------- |
| 常规底乐增益             | `-12 dB`（范围 -11 ~ -13 dB）            |
| 人声闪避 `duckingGainDb` | `-8 ~ -10 dB`，示例统一用 `-9`           |
| 段尾淡出                 | 0.4–0.6 秒，不硬切成死寂                 |
| 句间 / 幕间气口          | 0.18–0.30 秒                             |
| 微音效密度               | 每分钟 8–14 处，服务于关键转折与重点揭示 |
| 转场垫音提前量           | 见 `packaging/references/effects.md`     |

句间音乐冒头突兀时，先略降底乐 `gainDb` 或缩短停顿，不要加深闪避。

## 写法

- 单段铺底用 `bgm: { presetId | assetId, loopToEnd, gainDb, fadeInTicks, fadeOutTicks }`；分段用 `bgmSegments`（与 `bgm` 互斥，后段 `startTick` 等于前段 `endTick`）。多数片子一条气质的底乐贯穿即可，章节分明的强戏剧片再分 2–3 段；换段靠人声与淡变衔接。
- 可传作品里的音频素材 `assetId`（与 `presetId` 互斥）；单卡 `sfx` 最多 64 条。

```json
{
  "kind": "audio_package",
  "summary": "分段铺底乐并在关键转折挂微音效",
  "bgmSegments": [
    {
      "presetId": "editorial_groove",
      "startTick": 0,
      "endTick": 1800000,
      "gainDb": -12,
      "fadeOutTicks": 30000
    },
    {
      "presetId": "tech_pulse",
      "startTick": 1800000,
      "endTick": 3600000,
      "gainDb": -12,
      "fadeInTicks": 24000,
      "fadeOutTicks": 36000
    }
  ],
  "sfx": [
    { "sfxId": "impact", "startTick": 12000, "gainDb": -10 },
    { "sfxId": "marker", "startTick": 1200000, "gainDb": -10 },
    { "sfxId": "whoosh", "startTick": 1791000, "gainDb": -10 },
    { "sfxId": "check", "startTick": 3000000, "gainDb": -10 }
  ],
  "audioMix": { "duckingEnabled": true, "duckingGainDb": -9 }
}
```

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

## 内置微音效（17 种）

| 预设         | 打点时机                          |
| ------------ | --------------------------------- |
| `impact`     | 开场钩子、数字砸屏、重大结论      |
| `riser`      | 约 0.95 秒聚能，接切幕或 `impact` |
| `alert`      | 异常爆红、风险提示                |
| `marker`     | 荧光笔刷出重点                    |
| `paper_flip` | 纸卡飞入、翻页、让位对比          |
| `bubble`     | 聊天气泡、通知弹入                |
| `shutter`    | 截图定格、回放切入                |
| `glitch`     | 故障、加密、系统切换              |
| `whoosh`     | 大幅推拉、章节切换                |
| `click`      | 鼠标选框、按钮点击                |
| `pop`        | 贴纸、便签、图标弹入              |
| `ding`       | 灵感揭晓、数据首次点亮            |
| `check`      | 验证通过、状态确认                |
| `type`       | 代码步进、终端输入                |
| `swoosh`     | 下划线、花括号绘入                |
| `stamp`      | 印章落印、最终定锤                |
| `chime`      | 章节收束、片尾总结                |

## J-cut / L-cut

下一幕声音先交代动作用 J-cut，上一句要跨镜讲完用 L-cut。转场的 `fromClipId`、`toClipId` 指向同一 `voice` 或 `audio` 轨上首尾相接的两段，`audioOffsetTicks: -12000` 让后镜声音提前 0.2 秒，`18000` 让前镜声音延后 0.3 秒；零或省略沿用原切点。先核对素材入点与尾部余量。画面轨内嵌声流不参与此混音。
