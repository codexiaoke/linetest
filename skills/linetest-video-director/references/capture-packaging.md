# 录屏演示剪辑与包装

## 先剪出一条看得懂的操作线

1. 用 `get_work_outline` 定位录屏，调 `inspect_clip({ clipId })` 读采用候选、取段和点击 `clicks`。点击以原片首帧为零点，`x/y` 为画面内 0–1 坐标。空闲区间 `idleSpans` 由录屏旁车保存，`inspect_clip` 的公开返回只提供 `clip` 和 `clicks`。没点击的区间也可能是观众需要看的加载状态或计算结果。
2. 调 `propose_trim_capture_idles({ clipId })` 用录制事件粗剪等待并保留原片，核对 `trimmedSpanCount` 和修改卡投影。工具未接通时，可让创作者选中录屏后使用工作台剪等待入口，或在有已确认切点时通过 `propose_timeline_edit` 非破坏性拆剪。保留操作前的预备、反馈首次出现、结果稳定以及足够读字的停顿。
3. 粗剪采用后重新读大纲和片段，按新 ID 与素材取段找点击位置。正常速度正放时，特效的片段内时间是原片点击 tick 减 `sourceRange.startTick`；有倍速、倒放等映射时按采用候选换算，逐帧确认。保留少数决定流程走向的点击，普通重复移动不打点。

## 关键点击的三段式推近

用 `propose_effect` 提交 `zoom`，或用 `propose_timeline_edit` 把同一个点击的推近和标注放进一张卡。以下为一个片段内约 1.1 秒的推近示例。把范围中心放到已核对的焦点，推近倍率以按钮与反馈结果能同屏为准。

```json
{
  "summary": "推近录屏的运行按钮",
  "edit": {
    "kind": "effect",
    "clipId": "capture-01",
    "effect": {
      "id": "zoom-run",
      "kind": "zoom",
      "range": { "startTick": 90000, "endTick": 156000 },
      "region": { "x": 0.54, "y": 0.24, "width": 0.32, "height": 0.3 },
      "scale": 1.45,
      "enterFraction": 0.22,
      "exitFraction": 0.2,
      "easing": "smooth"
    }
  }
}
```

点击前开始推近，中段让观众读结果，下一次操作前回到全景。 `annotation` 选圈注 `circle` 指明按钮，`highlighter` 覆在结果文字下，`leader` 引线只写短标签。有隐私内容时用 `privacy` 并检查全部经过帧。若素材缩放或取段改变，复看开始、推近峰值和退场时的标注位置。

## 包装成一段讲解

先用 1–3 秒结果画面交代这段操作能解决什么，再进入平视全景指路。口播说操作意图，镜头显示手段和结果。单句用 `synthesize_narration`，多句用 `batch_synthesize_narration`，核对点击、字幕与话音。轻柔底乐可用 `propose_audio_package` 选择 `minimal_focus`，仅在状态完成处用轻微 `check`。交付前用 `inspect_frames` 核对推近、标注和字幕，在预览中连播切点确认没有剪掉因果。
