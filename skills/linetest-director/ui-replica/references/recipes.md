# 界面复刻示例

两套可以直接改用的完整代码。提交时 `runtime` 填 `html`，`props` 按示例结构填文案。示例 1 片段时长 3.5 秒，示例 2 约 3.5 秒；改时长时同步调整 `pointerPath` 与镜头关键帧的秒数，节奏按技能第 4 节，不要为了凑时长放慢。

## 1. 设置页：打开开关，出现保存提示

演示“点一个开关，界面给出反馈”。镜头和光标同时推向开关，提示出现后停住让观众读，最后拉回全景。

`props`：

```json
{
  "labels": {
    "app": "Notes",
    "nav": ["通用", "同步", "快捷键", "关于"],
    "title": "通用",
    "rows": [
      { "name": "深色模式", "hint": "跟随系统外观" },
      { "name": "自动保存", "hint": "每次修改后立即保存到本机" },
      { "name": "拼写检查", "hint": "输入时标出拼写错误" }
    ],
    "toast": "已开启自动保存"
  }
}
```

代码：

```js
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );

// 开关所在行的下标；光标与镜头都对准它。
const TARGET_ROW = 1;

export function pointerPath() {
  return [
    { at: 0.15, x: 0.3, y: 0.8 },
    { at: 0.62, target: 'toggle', ease: 'easeInOutCubic' }, // 走过去，镜头同时推近
    { at: 0.75, target: 'toggle', click: true }, // 停稳后再点
    { at: 2.7, target: 'toggle' },
    { at: 3.1, x: 0.86, y: 0.86 },
  ];
}

export function renderFrame(ctx) {
  const L = ctx.props.labels;
  const k = ctx.width / 1920;
  const px = (v) => Math.round(v * k * 10) / 10 + 'px';
  const t = ctx.timeSec;
  const since = ctx.ui.since('toggle');
  const on = since >= 0.1; // 按下约 75 毫秒，松开后再切换状态
  const knob = on ? ctx.motion.beat(since, 0.1, 0.18, 'easeOutCubic') : 0;
  const toastIn = on ? ctx.motion.beat(since, 0.3, 0.3, 'easeOutCubic') : 0;

  const nav = L.nav
    .map((item, i) => `<div class="nav${i === 0 ? ' active' : ''}">${esc(item)}</div>`)
    .join('');
  const rows = L.rows
    .map((row, i) => {
      const isTarget = i === TARGET_ROW;
      const checked = isTarget ? on : i === 0;
      return `<div class="row">
        <div><div class="name">${esc(row.name)}</div><div class="hint">${esc(row.hint)}</div></div>
        <div class="switch${checked ? ' on' : ''}"${isTarget ? ' data-lt-id="toggle"' : ''}>
          <div class="knob" style="left:${px(4 + (isTarget ? knob : checked ? 1 : 0) * 28)}"></div>
        </div>
      </div>`;
    })
    .join('');
  const toast =
    toastIn > 0
      ? `<div class="toast" data-lt-id="toast" style="transform:translateY(${px((1 - toastIn) * 24)});opacity:${toastIn}">${esc(L.toast)}</div>`
      : '';

  return {
    html: `<div class="desk"><div class="win">
      <div class="bar"><i></i><i></i><i></i><span>${esc(L.app)}</span></div>
      <div class="body"><div class="side">${nav}</div>
        <div class="main"><h1>${esc(L.title)}</h1>${rows}</div></div>
      ${toast}
    </div></div>`,
    css: `
      .desk { width:100%; height:100%; display:flex; align-items:center; justify-content:center;
        background:linear-gradient(160deg,#eef2f7,#dfe6ef); font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif; }
      .win { position:relative; width:${px(1280)}; height:${px(760)}; border-radius:${px(16)}; background:#fff;
        box-shadow:0 ${px(24)} ${px(60)} #1e293b2e; overflow:hidden; display:flex; flex-direction:column; }
      .bar { height:${px(48)}; display:flex; align-items:center; gap:${px(8)}; padding:0 ${px(18)}; background:#f6f7f9; border-bottom:1px solid #e5e7eb; }
      .bar i { width:${px(12)}; height:${px(12)}; border-radius:50%; background:#d1d5db; }
      .bar span { margin-left:${px(12)}; font-size:${px(15)}; color:#6b7280; }
      .body { flex:1; display:flex; }
      .side { width:${px(240)}; padding:${px(20)} ${px(12)}; background:#fafafa; border-right:1px solid #eef0f3; }
      .nav { padding:${px(10)} ${px(14)}; border-radius:${px(8)}; font-size:${px(17)}; color:#4b5563; }
      .nav.active { background:#e8f0fe; color:#1d4ed8; font-weight:600; }
      .main { flex:1; padding:${px(36)} ${px(48)}; }
      h1 { margin:0 0 ${px(20)}; font-size:${px(30)}; color:#111827; }
      .row { display:flex; align-items:center; justify-content:space-between; padding:${px(20)} 0; border-bottom:1px solid #f0f1f4; }
      .name { font-size:${px(20)}; color:#111827; }
      .hint { margin-top:${px(4)}; font-size:${px(15)}; color:#6b7280; }
      .switch { position:relative; width:${px(60)}; height:${px(32)}; border-radius:${px(16)}; background:#d1d5db; }
      .switch.on { background:#2563eb; }
      .knob { position:absolute; top:${px(4)}; width:${px(24)}; height:${px(24)}; border-radius:50%; background:#fff; box-shadow:0 1px 3px #0003; }
      .toast { position:absolute; left:50%; bottom:${px(40)}; margin-left:${px(-150)}; width:${px(300)}; padding:${px(14)} 0;
        text-align:center; border-radius:${px(12)}; background:#111827; color:#fff; font-size:${px(18)}; }
    `,
    // 0.15–0.65 秒和光标一起推近，开关、它的名字和下方提示都留在画面里；停住读完提示，2.7–3.2 秒拉回全景。
    camera: {
      x: ctx.motion.keyframes(t, [
        { at: 0.15, value: 0.5 },
        { at: 0.65, value: 0.6 },
        { at: 2.7, value: 0.6 },
        { at: 3.2, value: 0.5 },
      ]),
      y: ctx.motion.keyframes(t, [
        { at: 0.15, value: 0.5 },
        { at: 0.65, value: 0.6 },
        { at: 2.7, value: 0.6 },
        { at: 3.2, value: 0.5 },
      ]),
      zoom: ctx.motion.keyframes(t, [
        { at: 0.15, value: 1 },
        { at: 0.65, value: 1.4 },
        { at: 2.7, value: 1.4 },
        { at: 3.2, value: 1 },
      ]),
    },
    highlights: [{ target: 'toast', kind: 'glow', from: 1.2, to: 2.6 }],
  };
}
```

## 2. 搜索框：输入关键词，出现结果并强调一行

演示“输入、提交、等待、看结果”。打字按时间截断字符串，每秒 16 个字；加载用 0.4 秒的进度条；结果出来后用 `sweep` 强调最相关的一行。

`props`：

```json
{
  "labels": {
    "placeholder": "搜索文档",
    "query": "导出 4K 视频",
    "button": "搜索",
    "results": [
      { "title": "导出设置：分辨率与帧率", "path": "帮助中心 / 导出" },
      { "title": "如何导出 4K 视频", "path": "帮助中心 / 导出 / 常见问题" },
      { "title": "导出失败的常见原因", "path": "帮助中心 / 故障排查" }
    ],
    "best": 1
  }
}
```

代码：

```js
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );

const TYPE_START = 0.65; // 点中输入框后开始打字
const CHARS_PER_SEC = 16;

export function pointerPath(ctx) {
  const typed = Array.from(ctx.props.labels.query).length / CHARS_PER_SEC;
  const submitAt = TYPE_START + typed + 0.45;
  return [
    { at: 0.1, x: 0.5, y: 0.8 },
    { at: 0.42, target: 'input' },
    { at: 0.52, target: 'input', click: true },
    { at: TYPE_START + typed, target: 'input' }, // 打字时光标停在输入框
    { at: submitAt - 0.12, target: 'search' },
    { at: submitAt, target: 'search', click: true },
    { at: submitAt + 0.45, x: 0.9, y: 0.9 },
  ];
}

export function renderFrame(ctx) {
  const L = ctx.props.labels;
  const k = ctx.width / 1920;
  const px = (v) => Math.round(v * k * 10) / 10 + 'px';
  const t = ctx.timeSec;
  const chars = Array.from(L.query);
  const focused = ctx.ui.since('input') >= 0.1;
  const shown = focused
    ? Math.max(0, Math.min(chars.length, Math.floor((t - TYPE_START) * CHARS_PER_SEC)))
    : 0;
  const submitted = ctx.ui.since('search');
  const loading = submitted >= 0.1 && submitted < 0.5;
  const done = submitted >= 0.5;
  const bestAt = ctx.ui.clickedAt('search');

  const field =
    shown > 0
      ? esc(chars.slice(0, shown).join('')) +
        (focused && !done ? '<span class="caret"></span>' : '')
      : `<span class="ph">${esc(L.placeholder)}</span>${focused ? '<span class="caret"></span>' : ''}`;
  const results = done
    ? L.results
        .map((r, i) => {
          const enter = ctx.motion.beat(submitted, 0.5 + i * 0.08, 0.25);
          if (enter <= 0) return ''; // 还没出场的行不输出，不用透明度 0 藏着
          return `<div class="item" ${i === L.best ? 'data-lt-id="best"' : ''} style="opacity:${enter};transform:translateY(${px((1 - enter) * 12)})">
            <div class="t">${esc(r.title)}</div><div class="p">${esc(r.path)}</div></div>`;
        })
        .join('')
    : '';

  return {
    html: `<div class="page"><div class="card">
      <div class="search">
        <div class="input${focused ? ' focus' : ''}" data-lt-id="input">${field}</div>
        <div class="btn" data-lt-id="search">${esc(L.button)}</div>
      </div>
      ${loading ? `<div class="bar"><div style="width:${Math.round(((submitted - 0.1) / 0.4) * 100)}%"></div></div>` : ''}
      <div class="list">${results}</div>
    </div></div>`,
    css: `
      .page { width:100%; height:100%; display:flex; justify-content:center; padding-top:${px(150)}; box-sizing:border-box;
        background:#f4f6fb; font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif; }
      .card { width:${px(1100)}; }
      .search { display:flex; gap:${px(14)}; }
      .input { flex:1; height:${px(64)}; display:flex; align-items:center; padding:0 ${px(22)}; border-radius:${px(14)};
        background:#fff; border:2px solid #e3e7ee; font-size:${px(24)}; color:#111827; }
      .input.focus { border-color:#2563eb; box-shadow:0 0 0 ${px(4)} #2563eb22; }
      .ph { color:#9ca3af; }
      .caret { display:inline-block; width:2px; height:${px(28)}; margin-left:2px; background:#2563eb; }
      .btn { width:${px(140)}; height:${px(64)}; display:flex; align-items:center; justify-content:center; border-radius:${px(14)};
        background:#2563eb; color:#fff; font-size:${px(22)}; font-weight:600; }
      .bar { height:${px(4)}; margin-top:${px(18)}; border-radius:2px; background:#e5e7eb; overflow:hidden; }
      .bar div { height:100%; background:#2563eb; }
      .list { margin-top:${px(26)}; display:flex; flex-direction:column; gap:${px(12)}; }
      .item { padding:${px(18)} ${px(22)}; border-radius:${px(12)}; background:#fff; border:1px solid #eceff4; }
      .t { font-size:${px(22)}; color:#111827; }
      .p { margin-top:${px(6)}; font-size:${px(16)}; color:#6b7280; }
    `,
    highlights:
      bestAt === undefined
        ? []
        : [{ target: 'best', kind: 'sweep', from: bestAt + 0.8, to: bestAt + 1.8 }],
  };
}
```

要点：

- 光标在点击前重复一次同一个 `target`，就会先停稳再点。两步之间光标一直在走，想让它早点到就加一个停留步。
- 状态切换一律用 `ctx.ui.since(...)` 推出来，不要在别处另记时间。
- `sweep` 是刷过之后保持高亮直到 `to`；同一时刻只强调一处。
