# 旁白节奏、配音与混音

## 先定一句话的节拍

单句建议 12–28 字、3–6 秒。短主谓，一句只说一个动作或因果。术语扎堆时拆句，关键数字后留 0.25–0.4 秒（15,000–24,000 ticks）气口。时间轴用整数 60,000 ticks/s，3 秒为 180,000 ticks，5 秒为 300,000 ticks。按绝对帧号与有理数 fps 换算，避免非整数帧率下的逐帧取整误差。

先从 `get_work_outline` 读 `pronunciationDict`，把容易误读的中英术语（如 Redis、P99、多音字）写成 `{ id, term, reading, caseSensitive? }`。用 `propose_timeline_edit` 的 `set_pronunciation_dict` 合并提交完整规则，保留已有条目。用真实试听确认读音，字幕仍保留术语原文。读 `list_assets` 的 `speechProfiles`、`activeSpeechProfileId` 和引擎状态，优先沿用当前已启用且已配置的档，确需更换才传 `profileId`。摘要为空时按引擎状态处理，服务凭据由创作者在工作台设置。

## 何时批配、何时重配

- 存在多条已采用旁白时，用 `batch_synthesize_narration({ clipIds, syncVisualTrack: true, retimeStrategy: "ripple" })`。优先列出本次要合成的片段 ID，核对 `synthesizedClipIds`、`durationByClip`、`visualSynced`、`clampedMainClips` 与 `beatsNeedRealign`，检查主画延展或收缩、下一幕切点、整幕叠加/点状音效/铺满底乐跟随和词锚。配音与必要的时间调整放同一张卡。若中途单句超时或失败而部分完成，已完成句子仍会生成修改卡，先向创作者说明已完成/失败句数及原因，待当前卡接受后再将失败片段与 `remainingClipIds` 合并传入 `clipIds` 续配（或对问题句改用 `synthesize_narration` 单独补配）。
- 只改一句时用 `synthesize_narration({ clipId, text, retimeStrategy })`，核对真实 `durationTicks` 与词锚，试听后再采用。若批量工具未接通，用它逐句补齐，按真实时长以 `propose_timeline_edit` 调整主画。
- `ripple` 在真实配音变长时顺延后续片段、变短时前移收拢多出空白（均保留原有句间停顿），搭配 `syncVisualTrack: true` 时主画、单主画/整幕叠加、点状音效同步延展或收缩，铺满全片的底乐与水印裁至新片尾（保留淡出时长与循环相位，其他局部音频不动）。被不透明原理模板完全遮挡的主画不受动画时长钳位、会正常收拢（记录于 `occlusionRelaxedMainClipIds`）；未遮挡主画受 0.5 秒或动画/转场/挂靠节点最小时长钳位时，多余时长保留为对应镜头尾停顿并同步回退后续旁白以维持全片声画对齐（绝不丢片段或漂移）。配音变短后的必查步骤：1）核对 `clampedMainClips` 与 `unappliedSeconds`，如确实需要进一步收紧，先缩短对应主画的原语动作/转场或换用模板再重配；2）核对 `beatsNeedRealign` 与 `beatsNeedRealignDetails`，宿主不会自动改写模板 `props`，应在配音卡采用后结合新 `words` 时间戳调 `propose_scene_template({ clipId })` 原位替换并重算 `beats`/`stages`；向创作者转述 `clampedMainClips` / `beatsNeedRealign` 时必须按 `title` 与 `beatsNeedRealignDetails` 点名片段标题与时间范围，不得只说「N 个片段」。硬性要求总长时用 `compress_gaps`（变长时优先吃掉句间空白、变短时不前移，空白留在句尾）。全程保留完整人声并尊重定稿锁（遇锁整组拦截）；停顿不足时精简台词重配，或申请更长镜头。为 `secondaryText` 写译文，试听后检查双语字幕的断句及遮挡。
- 静音版用 `propose_silent_pacing({ cpm: 220 })` 按每分钟阅读字数估算停留时间，公式或图表另留理解时间。工具未接通时按阅读结果提议调整片段时长。

## 一张音频包装卡

先确认旁白与画面切点。调用 `propose_audio_package` 时填写 `summary`，再按需要组合底乐 `bgm`、微音效 `sfx` 和闪避设置 `audioMix`。

```json
{
  "summary": "铺设轻柔底乐并标记操作完成",
  "bgm": { "presetId": "minimal_focus", "loopToEnd": true, "gainDb": -16 },
  "sfx": [{ "sfxId": "check", "startTick": 180000, "gainDb": -12 }],
  "audioMix": { "duckingEnabled": true, "duckingGainDb": -12 }
}
```

底乐和音效可分别选 `trackId`，`startTick` 是全片刻度。初听时将闪避深度放在 -10 ~ -14 dB，确保低音量下每个字仍能听清；听到音乐在句间反复冒头，优先降低底乐轨的基准增益。宿主拒绝包装工具时，可在工作台音频抽屉选预设素材，并用修改卡调整已入轨音频的混音或增益。

| 16 秒循环底乐      | 适配场景                         |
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

当下一幕音频能先交代动作时，用 J-cut 提前引入；需要上一句跨镜讲完时用 L-cut。转场的 `fromClipId`、`toClipId` 指向同一 `voice` 或 `audio` 轨上首尾相接、各自采用音频素材的两段。用 `audioOffsetTicks: -12000` 让后镜声音提前 0.2 秒，用 `audioOffsetTicks: 18000` 让前镜声音延后 0.3 秒。核对素材入点、尾部和时间轴余量；素材时长未知时只用已知取段内余量。零或省略沿用原切点，画面轨内嵌声流不参与此混音。成片排版复核查 `layout_qa`。
