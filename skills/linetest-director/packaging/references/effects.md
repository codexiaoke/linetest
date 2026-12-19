# 镜头怎么接

动作本来就连贯时直接切。跳剪想拉近说话人，用 `place_media` 的 `zoom: { scale: 1.12, target: "face" }`，产品细节可选 `"subject"`。结合构图与原片帧确认对焦对象。统一调色用 `set_style`，单镜可在入轨时指定 `colorGrade`。

`place_media` 和 `write_scene` 可在新镜内写 `transitionIn`，宿主自动匹配同轨前镜。例如顺着摇镜转场，让下一场的声音先到：

```json
{
  "transitionIn": {
    "kind": "whip_pan",
    "durationSec": 0.4,
    "audioLeadSec": 0.3,
    "sfx": "whoosh"
  }
}
```

- `whip_pan` 的 `direction` 跟随运动方向。钻入细节可用 `zoom_through`，焦点转换可用 `blur_dissolve`，时间流逝可用 `fade` 或 `light_leak`。转场长度按实际动作留量调整。
- `audioLeadSec` 控制声画错位。J-cut 让观众先听到新环境，L-cut 让上一句在新画面上讲完。检查原声是否保留、源片切点两端是否有余量。指定 `sfx` 时宿主自动按每条音效的实测峰值提前起音，让重音落在切点，别重复铺音。
- 需要贴着轮廓转场时，用 `write_scene` 把两段原片放进同一画面，以 `progress` 驱动 `clip-path` 或 SVG 遮罩。用 `preview_canvas` 看切点两侧与遮罩中段，再听混音小样。
