# 色板、版式与动效速查

可以从实拍里取色，让图解与现场光线相呼应。下表是可调整的起点。

## 色板与版式搭配

| 题材与气质             | 主题             | 底色 / 文字 / 强调          | 适合的版式                         |
| ---------------------- | ---------------- | --------------------------- | ---------------------------------- |
| 编辑纸白，科普、生活类 | `draft_paper`    | #f7f3ea / #1c1917 / #d97706 | 纸卡、实体投影、荧光笔扫证、手机壳 |
| 暗调，系统全景、技术   | `cyber_dark`     | #0b101b / #f8fafc / #38bdf8 | 少量大字、局部光效、线框与数据图   |
| 工程蓝图，链路拆解     | `blueprint`      | #0d2542 / #e0f2fe / #38bdf8 | 网格底、节点连线、步骤标注         |
| 数据对比，评测         | `review_light`   | #f4f6f9 / #0f172a / #10b981 | 同尺度柱图、对照表、指标卡         |
| 课程、论文精读         | `editorial_warm` | #fafaf7 / #18181b / #6366f1 | 干净留白、要点列表、公式           |

用明暗、留白和动势建立层次。连续镜头里同一对象的颜色和形态保持好认，转折处可有意改变。

## 运行时 API 速查

- `ctx.motion.cameraSequence(t, [{ at, x, y, zoom, ease? }])`：关键帧镜头，返回 `{ x, y, zoom }`；`springPop(t, startSec, opts?)`：0→1 弹性出场进度。
- `ctx.motion.spotlightDim(t, startSec, endSec, { dimOpacity, rampSec })`：其余元素的透明度；`stagger(index, t, startSec, stepSec, durationSec, ease?)`：错峰入场。

## 示例：咖啡订单确认幕（html，约 8 秒）

文案走 `props`，颜色取自上表 `draft_paper`。

`props`：

```json
{
  "labels": {
    "eyebrow": "ORDER",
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
  const t = ctx.timeSec;
  const m = ctx.motion;
  const card = m.springPop(t, 0.2, { stiffness: 260, damping: 18 });
  const status = m.springPop(t, 1.6, { stiffness: 260, damping: 18 });
  const stamp = m.springPop(t, 3.0, { stiffness: 320, damping: 16 });
  const dim = m.spotlightDim(t, 2.9, 8.0, { dimOpacity: 0.3, rampSec: 0.25 });
  const camera = m.cameraSequence(t, [
    { at: 0, x: 0.5, y: 0.46, zoom: 1 },
    { at: 2.9, x: 0.5, y: 0.46, zoom: 1 },
    { at: 3.4, x: 0.5, y: 0.44, zoom: 1.12, ease: 'easeOutCubic' },
    { at: 8.0, x: 0.5, y: 0.44, zoom: 1.12 },
  ]);
  return {
    camera,
    css: `.stage{width:100%;height:100%;display:flex;align-items:center;justify-content:center;padding-block-end:8%;box-sizing:border-box;background:#f7f3ea;font-family:-apple-system,"PingFang SC",sans-serif;color:#1c1917}
      .card{position:relative;width:min(72%, 40em);padding:44px 48px;border-radius:26px;background:#fffdf8;box-shadow:0 30px 70px rgba(45,35,20,.14)}
      .eyebrow{font-size:20px;letter-spacing:.12em;color:#78716c;font-weight:700}
      .row{display:flex;justify-content:space-between;align-items:baseline;padding:18px 0;border-bottom:1px dashed rgba(28,25,23,.16);font-size:30px;font-weight:600}
      .total{font-size:72px;font-weight:900}
      .status{margin-top:24px;padding:20px 24px;border-radius:16px;background:#fef3c7;color:#92400e;font-size:28px;font-weight:700}
      .stamp{position:absolute;right:36px;top:30px;padding:8px 22px;border:5px solid #d97706;border-radius:10px;color:#d97706;font-size:34px;font-weight:900}`,
    html: `<div class="stage"><div class="card">
      <div style="opacity:${dim}"><div class="eyebrow">${esc(L.eyebrow)}</div>
      <div class="row"><span>${esc(L.item)}</span></div>
      <div class="row"><span class="total">${esc(L.total)}</span></div></div>
      ${status > 0.01 ? `<div class="status" style="opacity:${Math.min(1, status * 1.5)};transform:translateY(${((1 - status) * 24).toFixed(1)}px)">${esc(L.status)}</div>` : ''}
      ${stamp > 0.01 ? `<div class="stamp" style="opacity:${Math.min(1, stamp * 1.8)};transform:rotate(-8deg) scale(${(1.45 - 0.45 * stamp).toFixed(3)})">${esc(L.stamp)}</div>` : ''}
    </div></div>`,
  };
}
```
