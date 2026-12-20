# 色板、版式与动效速查

## 配色从画面方案来

配色按 `visual-design` 的画面方案定：从这部片子的画面世界和真实素材里取色。定好后用 `edit_timeline` 的 `set_style` 传 `visualTheme`，写进作品主题：

```json
{
  "op": "set_style",
  "visualTheme": {
    "background": "<底色 #rrggbb>",
    "foreground": "<文字色 #rrggbb>",
    "accent": "<强调色 #rrggbb>",
    "surface": "<卡片或物体表面色 #rrggbb>",
    "fontFamily": "sans-serif"
  }
}
```

代码画面从 `ctx.theme` 读 `background`、`foreground`、`accent` 和 `surface`，字幕和模板也跟着作品主题走。新作品自带的深色主题只是占位，不代表这部片子的配色。画面方案需要更多颜色时，在 `props` 里放一组具名色值，全片复用。

作品内置了几套主题，用户选了模板或明确要某种风格时可以直接套用。自己设计画面方案时，颜色从方案里来，不要从下表挑一套最接近的。

| 气质     | 主题             | 底色 / 文字 / 强调          |
| -------- | ---------------- | --------------------------- |
| 纸白编辑 | `draft_paper`    | #f7f3ea / #1c1917 / #d97706 |
| 暗调光效 | `cyber_dark`     | #0b101b / #f8fafc / #38bdf8 |
| 工程蓝图 | `blueprint`      | #0d2542 / #e0f2fe / #38bdf8 |
| 浅色评测 | `review_light`   | #f4f6f9 / #0f172a / #10b981 |
| 暖白文档 | `editorial_warm` | #fafaf7 / #18181b / #6366f1 |

用明暗、留白和动势建立层次。连续镜头里同一对象的颜色和形态保持好认，转折处可有意改变。

## 运行时 API 速查

- `ctx.motion.cameraSequence(t, [{ at, x, y, zoom, ease? }])`：关键帧镜头，返回 `{ x, y, zoom }`；`springPop(t, startSec, opts?)`：0→1 弹性出场进度。
- `ctx.motion.spotlightDim(t, startSec, endSec, { dimOpacity, fadeSec })`：其余元素的透明度；`stagger(index, t, startSec, stepSec, durationSec, ease?)`：错峰入场。

## 示例：从全景推到特写（html，约 8 秒）

演示弹性出场、聚光压暗和推镜的写法。颜色全部取自 `ctx.theme`，文案走 `props`。版式和内容只为演示写法，按本片的画面方案重新设计。

`props`：

```json
{
  "labels": {
    "item": "燕麦拿铁 × 2",
    "total": "¥ 56",
    "status": "已确认，预计 8 分钟送达",
    "stamp": "已下单"
  }
}
```

代码：

```ts
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
function renderFrame(ctx) {
  const L = ctx.props.labels;
  const T = ctx.theme;
  const t = ctx.timeSec;
  const m = ctx.motion;
  const surface = T.surface || m.mixHex(T.background, T.foreground, 0.06);
  const card = m.springPop(t, 0.2, { stiffness: 260, damping: 18 });
  const status = m.springPop(t, 1.6, { stiffness: 260, damping: 18 });
  const stamp = m.springPop(t, 3.0, { stiffness: 320, damping: 16 });
  const dim = m.spotlightDim(t, 2.9, 8.0, { dimOpacity: 0.3, fadeSec: 0.25 });
  const camera = m.cameraSequence(t, [
    { at: 0, x: 0.5, y: 0.46, zoom: 1 },
    { at: 2.9, x: 0.5, y: 0.46, zoom: 1 },
    { at: 3.4, x: 0.62, y: 0.4, zoom: 1.5, ease: 'easeInOutCubic' },
    { at: 8.0, x: 0.62, y: 0.4, zoom: 1.5 },
  ]);
  return {
    camera,
    css: `.stage{width:100%;height:100%;display:flex;align-items:center;justify-content:center;padding-block-end:8%;box-sizing:border-box;background:${T.background};font-family:${T.fontFamily};color:${T.foreground}}
      .card{position:relative;width:min(72%, 40em);padding:44px 48px;border-radius:26px;background:${surface};box-shadow:0 30px 70px ${m.withAlpha(T.foreground, 0.14)}}
      .row{display:flex;justify-content:space-between;align-items:baseline;padding:18px 0;border-bottom:1px dashed ${m.withAlpha(T.foreground, 0.16)};font-size:40px;font-weight:600}
      .total{font-size:96px;font-weight:900}
      .status{margin-top:24px;padding:20px 24px;border-radius:16px;background:${m.withAlpha(T.accent, 0.16)};font-size:36px;font-weight:700}
      .stamp{position:absolute;right:36px;top:30px;padding:8px 22px;border:5px solid ${T.accent};border-radius:10px;color:${T.accent};font-size:40px;font-weight:900}`,
    html: `<div class="stage"><div class="card" style="opacity:${Math.min(1, card * 1.5)};transform:translateY(${((1 - card) * 40).toFixed(1)}px)">
      <div style="opacity:${dim}">
      <div class="row"><span>${esc(L.item)}</span></div>
      <div class="row"><span class="total">${esc(L.total)}</span></div></div>
      ${status > 0.01 ? `<div class="status" style="opacity:${Math.min(1, status * 1.5)};transform:translateY(${((1 - status) * 24).toFixed(1)}px)">${esc(L.status)}</div>` : ''}
      ${stamp > 0.01 ? `<div class="stamp" style="opacity:${Math.min(1, stamp * 1.8)};transform:rotate(-8deg) scale(${(1.45 - 0.45 * stamp).toFixed(3)})">${esc(L.stamp)}</div>` : ''}
    </div></div>`,
  };
}
```
