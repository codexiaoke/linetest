# 界面复刻示例

四套可直接改用的完整代码。提交时 `runtime` 填 `html`，`props` 按示例结构填文案；改时长时同步调整 `pointerPath` 与镜头关键帧秒数。尺寸与节奏是本例的取值，可按目标画幅和文案调整。

## 1. 设置页：打开开关，出现保存提示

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

```js
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const TARGET_ROW = 1; // 开关所在行的下标；光标与镜头都对准它
function pointerPath() {
  return [
    { at: 0.15, x: 0.3, y: 0.8 },
    { at: 0.62, target: 'toggle', ease: 'easeInOutCubic' },
    { at: 0.75, target: 'toggle', click: true }, // 停稳后再点
    { at: 2.7, target: 'toggle' },
    { at: 3.1, x: 0.86, y: 0.86 },
  ];
}
function renderFrame(ctx) {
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
      return `<div class="row"><div><div class="name">${esc(row.name)}</div><div class="hint">${esc(row.hint)}</div></div>
      <div class="switch${checked ? ' on' : ''}"${isTarget ? ' data-lt-id="toggle"' : ''}><div class="knob" style="left:${px(4 + (isTarget ? knob : checked ? 1 : 0) * 28)}"></div></div></div>`;
    })
    .join('');
  const toast =
    toastIn > 0
      ? `<div class="toast" data-lt-id="toast" style="transform:translateY(${px((1 - toastIn) * 24)});opacity:${toastIn}">${esc(L.toast)}</div>`
      : '';
  return {
    html: `<div class="desk"><div class="win"><div class="bar"><i></i><i></i><i></i><span>${esc(L.app)}</span></div>
      <div class="body"><div class="side">${nav}</div><div class="main"><h1>${esc(L.title)}</h1>${rows}</div></div>${toast}</div></div>`,
    css: `
      .desk{width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:linear-gradient(160deg,#eef2f7,#dfe6ef);font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
      .win{position:relative;width:${px(1280)};height:${px(760)};border-radius:${px(16)};background:#fff;box-shadow:0 ${px(24)} ${px(60)} #1e293b2e;overflow:hidden;display:flex;flex-direction:column}
      .bar{height:${px(48)};display:flex;align-items:center;gap:${px(8)};padding:0 ${px(18)};background:#f6f7f9;border-bottom:1px solid #e5e7eb}
      .bar i{width:${px(12)};height:${px(12)};border-radius:50%;background:#d1d5db}.bar span{margin-left:${px(12)};font-size:${px(15)};color:#6b7280}
      .body{flex:1;display:flex}.side{width:${px(240)};padding:${px(20)} ${px(12)};background:#fafafa;border-right:1px solid #eef0f3}
      .nav{padding:${px(10)} ${px(14)};border-radius:${px(8)};font-size:${px(17)};color:#4b5563}.nav.active{background:#e8f0fe;color:#1d4ed8;font-weight:600}
      .main{flex:1;padding:${px(36)} ${px(48)}}h1{margin:0 0 ${px(20)};font-size:${px(30)};color:#111827}
      .row{display:flex;align-items:center;justify-content:space-between;padding:${px(20)} 0;border-bottom:1px solid #f0f1f4}
      .name{font-size:${px(20)};color:#111827}.hint{margin-top:${px(4)};font-size:${px(15)};color:#6b7280}
      .switch{position:relative;width:${px(60)};height:${px(32)};border-radius:${px(16)};background:#d1d5db}.switch.on{background:#2563eb}
      .knob{position:absolute;top:${px(4)};width:${px(24)};height:${px(24)};border-radius:50%;background:#fff;box-shadow:0 1px 3px #0003}
      .toast{position:absolute;left:50%;bottom:${px(40)};margin-left:${px(-150)};width:${px(300)};padding:${px(14)} 0;text-align:center;border-radius:${px(12)};background:#111827;color:#fff;font-size:${px(18)}}`,
    // 0.15–0.65 秒和光标一起推近，开关、名字和提示都留在画面里；停住读完提示，2.7–3.2 秒拉回全景。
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

要点：这里的状态切换用 `ctx.ui.since(...)` 推出，不在别处另记时间。

## 2. 搜索框：输入关键词，出现结果并强调一行

打字按时间截断字符串，每秒 16 个字；加载用 0.4 秒进度条；结果出来后用 `sweep` 强调最相关的一行。

`props`：

```json
{
  "labels": {
    "placeholder": "搜索文档",
    "query": "导出 4K 视频",
    "button": "搜索",
    "best": 1,
    "results": [
      { "title": "导出设置：分辨率与帧率", "path": "帮助中心 / 导出" },
      { "title": "如何导出 4K 视频", "path": "帮助中心 / 导出 / 常见问题" },
      { "title": "导出失败的常见原因", "path": "帮助中心 / 故障排查" }
    ]
  }
}
```

```js
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const TYPE_START = 0.65; // 点中输入框后开始打字
const CHARS_PER_SEC = 16;
function pointerPath(ctx) {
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
function renderFrame(ctx) {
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
          if (enter <= 0) return ''; // 还没出场的行不输出
          return `<div class="item" ${i === L.best ? 'data-lt-id="best"' : ''} style="opacity:${enter};transform:translateY(${px((1 - enter) * 12)})"><div class="t">${esc(r.title)}</div><div class="p">${esc(r.path)}</div></div>`;
        })
        .join('')
    : '';
  return {
    html: `<div class="page"><div class="card"><div class="search">
        <div class="input${focused ? ' focus' : ''}" data-lt-id="input">${field}</div>
        <div class="btn" data-lt-id="search">${esc(L.button)}</div></div>
      ${loading ? `<div class="bar"><div style="width:${Math.round(((submitted - 0.1) / 0.4) * 100)}%"></div></div>` : ''}
      <div class="list">${results}</div></div></div>`,
    css: `
      .page{width:100%;height:100%;display:flex;justify-content:center;padding-top:${px(150)};box-sizing:border-box;background:#f4f6fb;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
      .card{width:${px(1100)}}.search{display:flex;gap:${px(14)}}
      .input{flex:1;height:${px(64)};display:flex;align-items:center;padding:0 ${px(22)};border-radius:${px(14)};background:#fff;border:2px solid #e3e7ee;font-size:${px(24)};color:#111827}
      .input.focus{border-color:#2563eb;box-shadow:0 0 0 ${px(4)} #2563eb22}.ph{color:#9ca3af}
      .caret{display:inline-block;width:2px;height:${px(28)};margin-left:2px;background:#2563eb}
      .btn{width:${px(140)};height:${px(64)};display:flex;align-items:center;justify-content:center;border-radius:${px(14)};background:#2563eb;color:#fff;font-size:${px(22)};font-weight:600}
      .bar{height:${px(4)};margin-top:${px(18)};border-radius:2px;background:#e5e7eb;overflow:hidden}.bar div{height:100%;background:#2563eb}
      .list{margin-top:${px(26)};display:flex;flex-direction:column;gap:${px(12)}}
      .item{padding:${px(18)} ${px(22)};border-radius:${px(12)};background:#fff;border:1px solid #eceff4}
      .t{font-size:${px(22)};color:#111827}.p{margin-top:${px(6)};font-size:${px(16)};color:#6b7280}`,
    highlights:
      bestAt === undefined
        ? []
        : [{ target: 'best', kind: 'sweep', from: bestAt + 0.8, to: bestAt + 1.8 }],
  };
}
```

要点：点击前重复一次同一 `target` 就会先停稳再点；`sweep` 刷过之后保持高亮到 `to`。

## 3. 参数化仿真手机壳（9:16 与 16:9 共用）

`props.phoneSide` 取 `'left'` 或 `'right'`（仅横屏生效）。文案全部走 `props.labels`；复刻具体 App 时先核对其真实色板与导航，再替换 `accentColor` 与文案。

`props`：

```json
{
  "phoneSide": "left",
  "accentColor": "#34C759",
  "labels": {
    "navBack": "返回",
    "navTitle": "设置",
    "rowA": "选项 A",
    "rowB": "选项 B",
    "targetRow": "目标开关",
    "crumb": "设置 › 目标开关",
    "beforeTitle": "开启时的状态",
    "afterTitle": "关闭后的状态",
    "beforeNote": "开启状态说明",
    "afterNote": "关闭状态说明",
    "beforeBadge": "待处理",
    "afterBadge": "已完成"
  }
}
```

```js
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const STATUS_SVG = `<svg viewBox="0 0 118 24" width="100%" height="100%" fill="#111827"><rect x="0" y="14" width="4.5" height="8" rx="1.5"/><rect x="7" y="10" width="4.5" height="12" rx="1.5"/><rect x="14" y="6" width="4.5" height="16" rx="1.5"/><rect x="21" y="2" width="4.5" height="20" rx="1.5"/><path d="M40 18.5a2.6 2.6 0 1 1 5.2 0a2.6 2.6 0 0 1-5.2 0zm-5-4.5c4.2-4 11-4 15.2 0l-2 2.1c-3-2.8-8.2-2.8-11.2 0zm-4.5-4.5c6.7-6.2 17.5-6.2 24.2 0l-2 2.1c-5.5-5-14.7-5-20.2 0z"/><rect x="68" y="4" width="42" height="18" rx="5" fill="none" stroke="#111827" stroke-width="2.2" opacity=".45"/><rect x="71" y="7" width="33" height="12" rx="2.5"/></svg>`;
function pointerPath() {
  return [
    { at: 0.3, x: 0.5, y: 0.7 },
    { at: 1.65, target: 'demo-sw' },
    { at: 1.82, target: 'demo-sw', click: true },
  ];
}
function renderFrame(ctx) {
  const L = ctx.props.labels;
  const portrait = ctx.height > ctx.width;
  const flip = ctx.props.phoneSide === 'right';
  const accent = String(ctx.props.accentColor ?? '#34C759');
  const s = ctx.width / (portrait ? 1080 : 1920);
  const k = portrait ? 1.95 : 1; // 手机内部 420px 基准，竖屏整体放大
  const u = (v) => Math.round(v * k * s * 10) / 10 + 'px';
  const px = (v) => Math.round(v * s * 10) / 10 + 'px';
  const t = ctx.timeSec;
  const since = ctx.ui.since('demo-sw');
  const offP =
    since >= 0.08 ? ctx.motion.ease('easeOutCubic', ctx.motion.clamp((since - 0.08) / 0.22)) : 0;
  const safe = offP > 0.5;
  const cx = portrait ? 0.5 : flip ? 0.72 : 0.28;
  const zoom = portrait ? 1.5 : 1.38;
  return {
    pointerStyle: 'touch',
    camera: ctx.motion.cameraSequence(t, [
      { at: 0, x: 0.5, y: 0.48, zoom: 1 },
      { at: 1.15, x: 0.5, y: 0.48, zoom: 1 },
      { at: 1.75, x: cx, y: 0.5, zoom, ease: 'easeInOutCubic' },
      { at: 2.75, x: cx, y: 0.5, zoom },
      { at: 3.35, x: 0.5, y: 0.48, zoom: 1, ease: 'easeOutCubic' },
    ]),
    css: `
      .stage{position:relative;width:100%;height:100%;box-sizing:border-box;display:flex;align-items:center;overflow:hidden;gap:${px(portrait ? 40 : 76)};
        flex-direction:${portrait ? 'column' : flip ? 'row-reverse' : 'row'};justify-content:${portrait ? 'flex-start' : 'space-between'};
        padding:${portrait ? `${px(96)} ${px(60)} ${px(360)}` : `${px(46)} ${px(96)} ${px(196)}`};color:#f8fafc;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;
        background:${safe ? 'radial-gradient(ellipse 70% 60% at 50% 40%,#0f402e,#080c0b 72%)' : 'radial-gradient(ellipse 70% 60% at 50% 40%,#43171b,#0b090b 72%)'}}
      .phone-wrap{position:relative;flex:none}.btn-l,.btn-r{position:absolute;background:linear-gradient(180deg,#595e66,#22252a);border-radius:${u(3)}}
      .btn-l{left:${u(-5)};top:${u(155)};width:${u(5)};height:${u(68)}}.btn-r{right:${u(-5)};top:${u(185)};width:${u(5)};height:${u(96)}}
      .phone{width:${u(420)};height:${u(portrait ? 640 : 832)};padding:${u(12)};border-radius:${u(54)};box-sizing:border-box;background:linear-gradient(145deg,#575c64,#1b1d22 34%,#32363e 72%,#131518);
        box-shadow:0 ${u(28)} ${u(72)} rgba(0,0,0,.68),0 0 ${u(64)} ${safe ? 'rgba(16,185,129,.34)' : 'rgba(239,68,68,.32)'}}
      .displayPanel{position:relative;width:100%;height:100%;border-radius:${u(42)};background:#F2F2F7;overflow:hidden;color:#111827}
      .st{height:${u(50)};padding:${u(12)} ${u(26)} 0;display:flex;align-items:center;justify-content:space-between;font-size:${u(16)};font-weight:700;position:relative}
      .isl{position:absolute;left:50%;top:${u(11)};transform:translateX(-50%);width:${u(116)};height:${u(30)};border-radius:999px;background:#0a0a0c}.ico{width:${u(78)};height:${u(15)}}
      .nav{height:${u(54)};display:flex;align-items:center;justify-content:center;position:relative;font-size:${u(20)};font-weight:600;border-bottom:1px solid #e2e2e7;padding:0 ${u(84)}}
      .back{position:absolute;left:${u(18)};font-size:${u(18)};font-weight:400}.grp{margin-top:${u(14)};background:#fff}
      .row{height:${u(64)};padding:0 ${u(20)};display:flex;align-items:center;justify-content:space-between;font-size:${u(19)};position:relative}
      .row+.row::before{content:"";position:absolute;left:${u(20)};right:0;top:0;height:1px;background:#E5E5EA}.row.hi{background:${safe ? '#ECFDF5' : '#FFF4F4'}}
      .sw{position:relative;width:${u(62)};height:${u(36)};border-radius:999px;background:#E5E5EA;flex:none}.sw.on{background:${accent}}
      .knob{position:absolute;top:${u(3)};width:${u(30)};height:${u(30)};border-radius:50%;background:#fff;box-shadow:0 2px 5px rgba(0,0,0,.22)}
      .home{position:absolute;left:50%;bottom:${u(10)};transform:translateX(-50%);width:${u(148)};height:${u(6)};border-radius:999px;background:#111827;opacity:.82}
      .board{flex:1;display:flex;flex-direction:column;gap:${px(portrait ? 18 : 26)};align-items:${portrait ? 'center' : 'stretch'};text-align:${portrait ? 'center' : 'left'}}
      .crumb{display:inline-flex;padding:${px(10)} ${px(22)};border-radius:999px;font-size:${px(portrait ? 30 : 22)};font-weight:700;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.16)}
      .h1{font-size:${px(portrait ? 76 : 64)};font-weight:900;line-height:1.2;color:${safe ? '#34d399' : '#fb7185'}}.note{font-size:${px(portrait ? 34 : 26)};line-height:1.5;color:#cbd5e1}
      .badge{align-self:${portrait ? 'center' : 'flex-start'};padding:${px(12)} ${px(26)};border-radius:${px(16)};font-size:${px(portrait ? 34 : 26)};font-weight:700;
        background:${safe ? 'rgba(16,185,129,.2)' : 'rgba(239,68,68,.18)'};border:1px solid ${safe ? 'rgba(16,185,129,.5)' : 'rgba(239,68,68,.45)'}}`,
    html: `<div class="stage">
      ${portrait ? `<div class="board"><div class="crumb">${esc(L.crumb)}</div><div class="h1">${esc(safe ? L.afterTitle : L.beforeTitle)}</div></div>` : ''}
      <div class="phone-wrap"><div class="btn-l"></div><div class="btn-r"></div>
        <div class="phone"><div class="displayPanel">
          <div class="st"><span>9:41</span><div class="isl"></div><div class="ico">${STATUS_SVG}</div></div>
          <div class="nav"><span class="back">‹ ${esc(L.navBack)}</span><span>${esc(L.navTitle)}</span></div>
          <div class="grp"><div class="row"><span>${esc(L.rowA)}</span></div><div class="row"><span>${esc(L.rowB)}</span></div></div>
          <div class="grp"><div class="row hi"><span>${esc(L.targetRow)}</span><div class="sw${safe ? '' : ' on'}" data-lt-id="demo-sw"><i class="knob" style="left:${u(29 - 26 * offP)}"></i></div></div></div>
          <div class="home"></div>
        </div></div></div>
      <div class="board">
        ${portrait ? '' : `<div class="crumb">${esc(L.crumb)}</div><div class="h1">${esc(safe ? L.afterTitle : L.beforeTitle)}</div>`}
        <div class="note">${esc(safe ? L.afterNote : L.beforeNote)}</div>
        <div class="badge">${esc(safe ? L.afterBadge : L.beforeBadge)}</div>
      </div>
    </div>`,
  };
}
```

状态翻转由 `ctx.ui.since('demo-sw')` 推出，面板与机身氛围光同帧联动。替换文案后，检查导航栏、触点与屏幕底部是否仍然清楚。

## 4. 手机键盘：拼音输入，点候选词上屏

触点、亮起的键、拼音、候选词和上屏的字都从同一张时间表 `taps` 算出来，不会出现触点在一个键上、亮的却是另一个键的情况。候选词要点了才上屏。竖屏 1080×1920 的取值，横屏按 `ctx.width` 缩放后放在画面一侧。

`props`：

```json
{
  "labels": {
    "pinyin": "wufan",
    "candidates": ["午饭", "五番", "舞"],
    "pick": 0,
    "placeholder": "添加备注"
  }
}
```

```js
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const START = 0.6; // 第一次按键的时刻
const STEP = 0.3; // 每个键之间的间隔，触点要来得及移过去
const RELEASE = 0.075; // 宿主按下态的时长，松开后字才出现
function schedule(L) {
  const taps = Array.from(L.pinyin).map((c, i) => ({ at: START + i * STEP, id: `k-${c}` }));
  const pickAt = START + taps.length * STEP + 0.35;
  return { taps, pickAt };
}
function pointerPath(ctx) {
  const { taps, pickAt } = schedule(ctx.props.labels);
  const path = [{ at: 0.2, x: 0.5, y: 0.62 }];
  for (const tap of taps) {
    path.push({ at: tap.at - 0.1, target: tap.id }); // 先落到键上
    path.push({ at: tap.at, target: tap.id, click: true });
  }
  path.push({ at: pickAt - 0.15, target: 'cand-pick' });
  path.push({ at: pickAt, target: 'cand-pick', click: true });
  path.push({ at: pickAt + 0.5, x: 0.5, y: 0.6 });
  return path;
}
function renderFrame(ctx) {
  const L = ctx.props.labels;
  const t = ctx.timeSec;
  const s = ctx.width / 1080;
  const px = (v) => Math.round(v * s * 10) / 10 + 'px';
  const { taps, pickAt } = schedule(L);
  const typed = taps.filter((tap) => t >= tap.at + RELEASE).length;
  const committed = t >= pickAt + RELEASE;
  const composing = committed ? '' : L.pinyin.slice(0, typed);
  const lit = taps.find((tap) => t >= tap.at && t < tap.at + 0.16); // 按下的键冒出放大气泡
  const keys = ROWS.map(
    (row) =>
      `<div class="row">${Array.from(row)
        .map((c) => {
          const id = `k-${c}`;
          const pop = lit && lit.id === id ? `<b class="pop">${c}</b>` : '';
          return `<div class="key" data-lt-id="${id}">${c}${pop}</div>`;
        })
        .join('')}</div>`,
  ).join('');
  const cands =
    composing.length > 0
      ? L.candidates
          .map(
            (w, i) =>
              `<span class="cand${i === L.pick ? ' first' : ''}"${i === L.pick ? ' data-lt-id="cand-pick"' : ''}>${esc(w)}</span>`,
          )
          .join('')
      : '';
  const field = committed
    ? esc(L.candidates[L.pick])
    : composing
      ? `<u>${esc(composing)}</u>`
      : `<span class="ph">${esc(L.placeholder)}</span>`;
  return {
    pointerStyle: 'touch',
    html: `<div class="screen"><div class="note">${field}<i class="caret"></i></div>
      <div class="kb"><div class="cands">${cands}</div>${keys}</div></div>`,
    css: `
      .screen{position:relative;width:100%;height:100%;background:#f2f2f7;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
      .note{position:absolute;left:${px(60)};right:${px(60)};top:${px(520)};height:${px(120)};display:flex;align-items:center;padding:0 ${px(36)};border-radius:${px(24)};background:#fff;font-size:${px(48)};color:#111827}
      .note u{text-decoration-color:#2563eb;text-underline-offset:${px(8)}}.ph{color:#9ca3af}
      .caret{display:inline-block;width:${px(4)};height:${px(56)};margin-left:${px(4)};background:#2563eb}
      .kb{position:absolute;left:0;right:0;bottom:0;padding:${px(12)} ${px(8)} ${px(80)};background:#d1d5db}
      .cands{height:${px(96)};display:flex;align-items:center;gap:${px(48)};padding:0 ${px(32)};font-size:${px(44)};color:#111827}
      .cand.first{color:#2563eb;font-weight:600}
      .row{display:flex;justify-content:center;gap:${px(12)};margin-top:${px(18)}}
      .key{position:relative;width:${px(92)};height:${px(124)};display:flex;align-items:center;justify-content:center;border-radius:${px(14)};background:#fff;font-size:${px(48)};color:#111827;box-shadow:0 ${px(3)} 0 #9ca3af}
      .pop{position:absolute;left:50%;bottom:${px(100)};width:${px(120)};height:${px(140)};margin-left:${px(-60)};display:flex;align-items:center;justify-content:center;border-radius:${px(18)};background:#fff;font-size:${px(72)};font-weight:400;box-shadow:0 ${px(8)} ${px(24)} #0003}`,
  };
}
```

要点：`taps` 是唯一的时间表。触点轨迹、键的气泡、拼音长度都由它算出，改拼音或间隔时三者一起变。有旁白时，用词戳给 `START` 和 `STEP` 取值，让打字落在说到这句话的时候。
