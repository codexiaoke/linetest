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

---

## 3. 9:16 仿真手机 + 微信 iOS 设置页（真机壳 + iOS 横向推页 + `camera` 推镜 + `touch` 触控）

适用于抖音/视频号/小红书的微信、支付宝、系统设置类竖屏演示。重点在于**既有高质感仿真 iPhone（钛金属边框、实体侧键、灵动岛、SVG 状态栏、底部 Home Indicator）与真实微信 iOS 8.0 / WeUI 界面（`#EDEDED` 灰底、`#FFFFFF` 分组白卡、`#E5E5E5` 内缩细线、`#07C160` 微信绿开关与「服务」卡、`#FA5151` 警报红按钮）**，又在点击核心开关前通过 `camera` 平滑推进到 1.5x 大特写，彻底避免“小手机远景看不清”或“删掉手机像假 PPT”。

### 微信 iOS 原生色板与结构速查（WeUI / 微信 8.0）

- **页面底色**：`#EDEDED`（设置/朋友权限/钱包/服务列表底色）
- **分组列表单元格**：`#FFFFFF`，行高约 `104–112px`（在 `820px` 宽真机内），行间 `1px solid #E5E5E5` 左侧缩进 `32px`，分组间距 `16px` `#EDEDED`
- **文字与图标**：主标题 `#191919`，分组提示/说明 `#7F7F7F`，右箭头 `>` `#B2B2B2`，微信品牌绿 `#07C160`，危险/解约红 `#FA5151`
- **关键页面真实结构**：
  - **「我」**：顶部白区（圆角头像 + 昵称 + 微信号 + 二维码）→ 独立分组「服务」（绿色双圆角盾/勾选图标）→「收藏 / 朋友圈 / 卡包 / 表情」→「设置」（蓝色齿轮图标）+ 底部 4 项标签栏（微信/通讯录/发现/我，「我」高亮 `#07C160`）
  - **「服务」**：顶部绿色 `#07C160` 圆角双格大卡（左「收付款」、右「钱包」带零钱余额）+ 下方「金融理财 / 生活服务」白卡片
  - **「钱包」→「支付设置」→「自动续费」**：白底分组列表，底部项「支付设置」→「自动续费」→ 列表列出已签约连续包月项目（彩色 App 图标 + 项目名 + `>`）→ 详情页底部红色/白底「关闭扣费服务」按钮 → 底部弹出 WeChat ActionSheet（半透明遮罩 + 顶部白圆角提示「停止扣费服务」+ 红色「仍要关闭」+ 8px 灰条 + 「取消」）
  - **「朋友权限」→「添加我的方式」**：组标题「可通过以下方式搜索到我」→ 白色分组行「微信号」「手机号」「QQ号」（右侧标准 iOS 胶囊开关：开 `#07C160` / 关 `#E5E5E5`）
  - **「朋友权限」→「朋友圈」**：白色分组行「允许陌生人查看十条朋友圈」（开关）+「允许朋友查看朋友圈的范围」（右侧「最近半年 >」）+ 底部灰字说明

### 可改用完整代码（仿真 iPhone 内 iOS 横向推页 + 真机微信开关特写）

```js
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );

// 真实 SVG 状态栏信号/Wi-Fi/电池图标，严禁用生硬文字或灰块代替
const STATUS_ICONS = `<svg viewBox="0 0 118 24" width="100%" height="100%" fill="#191919">
  <rect x="0" y="14" width="4.5" height="8" rx="1.5"/><rect x="7" y="10" width="4.5" height="12" rx="1.5"/>
  <rect x="14" y="6" width="4.5" height="16" rx="1.5"/><rect x="21" y="2" width="4.5" height="20" rx="1.5"/>
  <path d="M40 18.5a2.6 2.6 0 1 1 5.2 0a2.6 2.6 0 0 1-5.2 0zm-5-4.5c4.2-4 11-4 15.2 0l-2 2.1c-3-2.8-8.2-2.8-11.2 0zm-4.5-4.5c6.7-6.2 17.5-6.2 24.2 0l-2 2.1c-5.5-5-14.7-5-20.2 0z"/>
  <rect x="68" y="4" width="42" height="18" rx="5" fill="none" stroke="#191919" stroke-width="2.2" opacity=".45"/>
  <rect x="71" y="7" width="33" height="12" rx="2.5"/><rect x="112" y="9" width="3.5" height="8" rx="1.5" opacity=".45"/>
</svg>`;

export function pointerPath() {
  return [
    { at: 0.25, x: 0.62, y: 0.72 },
    { at: 0.78, target: 'entry-row' },
    { at: 0.92, target: 'entry-row', click: true }, // 点进二级页触发 iOS 横向推页
    { at: 2.1, target: 'target-switch' },
    { at: 2.28, target: 'target-switch', click: true }, // 推镜特写中关闭开关
  ];
}

export function renderFrame(ctx) {
  const L = ctx.props.labels;
  const s = ctx.width / 1080;
  const px = (v) => Math.round(v * s * 10) / 10 + 'px';
  const t = ctx.timeSec;
  const entered = ctx.ui.since('entry-row');
  const pushP =
    entered >= 0.08
      ? ctx.motion.ease('easeOutCubic', ctx.motion.clamp((entered - 0.08) / 0.34))
      : 0;
  const toggled = ctx.ui.since('target-switch');
  const offP =
    toggled >= 0.08 ? ctx.motion.ease('easeOutCubic', ctx.motion.clamp((toggled - 0.08) / 0.2)) : 0;
  const safe = offP > 0.5;
  const clickAt = ctx.ui.clickedAt('target-switch') ?? 2.28;

  return {
    pointerStyle: 'touch',
    camera: ctx.motion.cameraSequence(t, [
      { at: 0, x: 0.5, y: 0.45, zoom: 1 },
      { at: 1.45, x: 0.5, y: 0.45, zoom: 1 },
      { at: clickAt - 0.25, x: 0.54, y: 0.44, zoom: 1.52, ease: 'easeInOutCubic' },
      { at: clickAt + 1.15, x: 0.54, y: 0.44, zoom: 1.52 },
      { at: clickAt + 1.75, x: 0.5, y: 0.45, zoom: 1.04, ease: 'easeOutCubic' },
    ]),
    css: `
      .stage{position:relative;width:100%;height:100%;display:flex;flex-direction:column;align-items:center;padding-top:${px(96)};
        background:${safe ? 'radial-gradient(ellipse 90% 60% at 50% 34%,#0d3e2b,#080c0b 74%)' : 'radial-gradient(ellipse 90% 60% at 50% 34%,#421619,#0b090a 74%)'};
        font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;overflow:hidden}
      .head{width:${px(860)};display:flex;align-items:center;justify-content:space-between;margin-bottom:${px(24)}}
      .title{font-size:${px(54)};font-weight:900;color:#fff;letter-spacing:-0.02em}
      .pill{padding:${px(10)} ${px(22)};border-radius:999px;font-size:${px(26)};font-weight:800;color:#fff;
        background:${safe ? '#07C160' : '#FA5151'}}
      .phone-wrap{position:relative}
      .btn-l1,.btn-l2,.btn-r{position:absolute;background:linear-gradient(180deg,#52565e,#23262b);border-radius:${px(4)}}
      .btn-l1{left:${px(-7)};top:${px(220)};width:${px(7)};height:${px(96)}}
      .btn-l2{left:${px(-7)};top:${px(344)};width:${px(7)};height:${px(96)}}
      .btn-r{right:${px(-7)};top:${px(270)};width:${px(7)};height:${px(142)}}
      .phone{position:relative;width:${px(820)};height:${px(1260)};padding:${px(18)};border-radius:${px(74)};
        background:linear-gradient(145deg,#4f535b,#1b1d21 32%,#30343c 70%,#131518);
        box-shadow:0 ${px(36)} ${px(96)} rgba(0,0,0,.72),0 0 ${px(76)} ${safe ? 'rgba(7,193,96,.34)' : 'rgba(250,81,81,.30)'},inset 0 0 0 ${px(2)} rgba(255,255,255,.16)}
      .screen{position:relative;width:100%;height:100%;border-radius:${px(56)};background:#EDEDED;overflow:hidden;color:#191919}
      .status{position:relative;z-index:20;height:${px(80)};padding:${px(18)} ${px(44)} 0;display:flex;align-items:center;justify-content:space-between;background:#EDEDED}
      .time{font-size:${px(28)};font-weight:700;letter-spacing:-0.01em}
      .island{position:absolute;left:50%;top:${px(18)};transform:translateX(-50%);width:${px(212)};height:${px(54)};border-radius:999px;background:#0a0a0c;
        box-shadow:inset 0 0 0 1px rgba(255,255,255,.08)}
      .icons{width:${px(142)};height:${px(28)}}
      .views{position:relative;height:${px(1144)};overflow:hidden}
      .view{position:absolute;inset:0;background:#EDEDED}
      .wx-nav{height:${px(92)};display:flex;align-items:center;justify-content:center;position:relative;font-size:${px(34)};font-weight:600;border-bottom:1px solid #e1e1e1}
      .back{position:absolute;left:${px(28)};font-size:${px(32)};font-weight:400;color:#191919}
      .sec{padding:${px(28)} ${px(34)} ${px(14)};font-size:${px(26)};color:#7F7F7F}
      .grp{background:#FFFFFF}
      .row{height:${px(108)};padding:0 ${px(34)};display:flex;align-items:center;justify-content:space-between;font-size:${px(34)};position:relative}
      .row+.row::before{content:"";position:absolute;left:${px(34)};right:0;top:0;height:1px;background:#E5E5E5}
      .row.hi{background:${safe ? '#ECFDF5' : '#FFF4F4'}}
      .chev{color:#B2B2B2;font-size:${px(38)};font-weight:300}
      .sw{position:relative;width:${px(106)};height:${px(62)};border-radius:999px;background:#E5E5E5}
      .sw.on{background:#07C160}
      .knob{position:absolute;top:${px(4)};width:${px(54)};height:${px(54)};border-radius:50%;background:#fff;box-shadow:0 ${px(3)} ${px(8)} rgba(0,0,0,.22)}
      .note{padding:${px(22)} ${px(34)};font-size:${px(25)};line-height:1.5;color:#7F7F7F}
      .home{position:absolute;z-index:30;left:50%;bottom:${px(16)};transform:translateX(-50%);width:${px(268)};height:${px(10)};border-radius:999px;background:#191919;opacity:.85}
    `,
    html: `<div class="stage">
      <div class="head"><div class="title">${esc(safe ? L.doneTitle : L.warnTitle)}</div><div class="pill">${esc(safe ? L.doneBadge : L.warnBadge)}</div></div>
      <div class="phone-wrap">
        <div class="btn-l1"></div><div class="btn-l2"></div><div class="btn-r"></div>
        <div class="phone"><div class="screen">
          <div class="status"><span class="time">9:41</span><div class="island"></div><div class="icons">${STATUS_ICONS}</div></div>
          <div class="views">
            <div class="view" style="transform:translateX(${px(-pushP * 220)});opacity:${1 - pushP * 0.35}">
              <div class="wx-nav"><span class="back">‹ 设置</span><span>朋友权限</span></div>
              <div class="sec">加我为朋友</div>
              <div class="grp">
                <div class="row"><span>加我为朋友时需要验证</span><div class="sw on"><i class="knob" style="left:${px(48)}"></i></div></div>
                <div class="row" data-lt-id="entry-row"><span>添加我的方式</span><span class="chev">›</span></div>
              </div>
              <div class="sec">动态权限</div>
              <div class="grp"><div class="row"><span>朋友圈</span><span class="chev">›</span></div></div>
            </div>
            ${
              pushP > 0.001
                ? `<div class="view" style="transform:translateX(${px((1 - pushP) * 784)});box-shadow:${px(-16)} 0 ${px(40)} rgba(0,0,0,.12)">
                    <div class="wx-nav"><span class="back">‹ 朋友权限</span><span>添加我的方式</span></div>
                    <div class="sec">可通过以下方式搜索到我</div>
                    <div class="grp">
                      <div class="row"><span>微信号</span><div class="sw on"><i class="knob" style="left:${px(48)}"></i></div></div>
                      <div class="row hi"><span>手机号</span><div class="sw${safe ? '' : ' on'}" data-lt-id="target-switch"><i class="knob" style="left:${px(48 - 44 * offP)}"></i></div></div>
                      <div class="row"><span>QQ号</span><div class="sw"><i class="knob" style="left:${px(4)}"></i></div></div>
                    </div>
                    <div class="note">${esc(safe ? L.doneNote : L.warnNote)}</div>
                  </div>`
                : ''
            }
          </div>
          <div class="home"></div>
        </div></div>
      </div>
    </div>`,
  };
}
```

---

## 4. 16:9 横屏仿真手机双栏演播室（左机右演 / 右机左演 + 实时后果联动 + `touch` 触控）

在 `1920×1080` 宽银幕下演示手机 App 时，**绝不能把一台竖手机孤零零放在画布正中央、两边留出黑洞**！采用 **Apple Keynote / 数码评测演播室非对称双栏结构**：

- **手机区（`418×832px`，`top: 46px`，底边严格止于 `878px` 以避让底部 18% 字幕）**：真实钛金属边框、侧边实体键、灵动岛、SVG 状态栏、原生微信 `#EDEDED`/`#FFFFFF`/`#07C160` 界面与底部 Home Indicator，`overflow: hidden` 防穿帮。
- **实时联动叙事区（宽 `1180px`）**：放巨字标题、步骤面包屑、与手机开关**同一帧联动翻转**的痛点后果板（例如右侧 10 张朋友圈照片在左侧手指关开关瞬间集体虚化上锁，或左侧陌生人搜索结果在右侧关手机号瞬间打上翡翠绿安全盾），相邻两幕左右互换机位避免审美疲劳。
- **关键开关时刻用 `camera` 向手机一侧轻推（`zoom: 1.32–1.48`）**，并始终显式返回 **`pointerStyle: 'touch'`**；严禁写 `@media (prefers-color-scheme)` 或 `devicePixelRatio` 等环境查询。

```js
// 16:9 横屏「左机右演 · 微信朋友圈开关与 10 图安全锁实时联动」（html 运行时 + touch 触控）
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );

const STATUS_SVG = `<svg viewBox="0 0 118 24" width="100%" height="100%" fill="#191919">
  <rect x="0" y="14" width="4.5" height="8" rx="1.5"/><rect x="7" y="10" width="4.5" height="12" rx="1.5"/>
  <rect x="14" y="6" width="4.5" height="16" rx="1.5"/><rect x="21" y="2" width="4.5" height="20" rx="1.5"/>
  <path d="M40 18.5a2.6 2.6 0 1 1 5.2 0a2.6 2.6 0 0 1-5.2 0zm-5-4.5c4.2-4 11-4 15.2 0l-2 2.1c-3-2.8-8.2-2.8-11.2 0zm-4.5-4.5c6.7-6.2 17.5-6.2 24.2 0l-2 2.1c-5.5-5-14.7-5-20.2 0z"/>
  <rect x="68" y="4" width="42" height="18" rx="5" fill="none" stroke="#191919" stroke-width="2.2" opacity=".45"/>
  <rect x="71" y="7" width="33" height="12" rx="2.5"/><rect x="112" y="9" width="3.5" height="8" rx="1.5" opacity=".45"/>
</svg>`;

const LOCK_SVG = `<svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="#34d399" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2.5"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`;

export function pointerPath() {
  return [
    { at: 0.3, x: 0.28, y: 0.68 },
    { at: 1.65, target: 'wx-moments-sw' },
    { at: 1.82, target: 'wx-moments-sw', click: true },
  ];
}

export function renderFrame(ctx) {
  const L = ctx.props.labels;
  const s = ctx.width / 1920;
  const px = (v) => Math.round(v * s * 10) / 10 + 'px';
  const t = ctx.timeSec;
  const since = ctx.ui.since('wx-moments-sw');
  const offP =
    since >= 0.08 ? ctx.motion.ease('easeOutCubic', ctx.motion.clamp((since - 0.08) / 0.22)) : 0;
  const safe = offP > 0.5;
  const flip = ctx.props.phoneSide === 'right'; // 设为 true 即可一键切换「左后果 + 右真机」打破连幕雷同

  const tiles = Array.from({ length: 10 }, (_, i) => {
    const hue = [24, 198, 340, 162, 42, 224, 12, 180, 285, 145][i];
    return `<div class="tile" style="background:linear-gradient(145deg,hsl(${hue} 48% 34%),hsl(${(hue + 28) % 360} 38% 18%))">
      <div class="tile-blur" style="opacity:${offP}"></div>
      ${safe ? `<div class="lock-dot">${LOCK_SVG}</div>` : `<div class="tag-num">#${i + 1}</div>`}
    </div>`;
  }).join('');

  return {
    pointerStyle: 'touch',
    camera: ctx.motion.cameraSequence(t, [
      { at: 0, x: 0.5, y: 0.48, zoom: 1 },
      { at: 1.15, x: 0.5, y: 0.48, zoom: 1 },
      { at: 1.75, x: flip ? 0.72 : 0.28, y: 0.46, zoom: 1.38, ease: 'easeInOutCubic' },
      { at: 2.75, x: flip ? 0.72 : 0.28, y: 0.46, zoom: 1.38 },
      { at: 3.35, x: 0.5, y: 0.48, zoom: 1, ease: 'easeOutCubic' },
    ]),
    css: `
      .stage{position:relative;width:100%;height:100%;padding:${px(46)} ${px(96)} ${px(196)};box-sizing:border-box;
        display:flex;flex-direction:${flip ? 'row-reverse' : 'row'};align-items:center;justify-content:space-between;gap:${px(76)};
        background:${safe ? 'radial-gradient(ellipse 68% 72% at 28% 45%,#0f402e,#080c0b 72%)' : 'radial-gradient(ellipse 68% 72% at 28% 45%,#43171b,#0b090b 72%)'};
        font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;color:#f8fafc;overflow:hidden}
      .phone-wrap{position:relative;flex:none}
      .btn-l,.btn-r{position:absolute;background:linear-gradient(180deg,#595e66,#22252a);border-radius:${px(3)}}
      .btn-l{left:${px(-5)};top:${px(155)};width:${px(5)};height:${px(68)}}
      .btn-r{right:${px(-5)};top:${px(185)};width:${px(5)};height:${px(96)}}
      .phone{width:${px(418)};height:${px(832)};padding:${px(12)};border-radius:${px(54)};box-sizing:border-box;
        background:linear-gradient(145deg,#575c64,#1b1d22 34%,#32363e 72%,#131518);
        box-shadow:0 ${px(28)} ${px(72)} rgba(0,0,0,.68),0 0 ${px(64)} ${safe ? 'rgba(7,193,96,.34)' : 'rgba(250,81,81,.32)'},inset 0 0 0 1px rgba(255,255,255,.18)}
      .screen{position:relative;width:100%;height:100%;border-radius:${px(42)};background:#EDEDED;overflow:hidden;color:#191919}
      .st{height:${px(50)};padding:${px(12)} ${px(26)} 0;display:flex;align-items:center;justify-content:space-between;font-size:${px(16)};font-weight:700;position:relative}
      .isl{position:absolute;left:50%;top:${px(11)};transform:translateX(-50%);width:${px(116)};height:${px(30)};border-radius:999px;background:#0a0a0c}
      .ico{width:${px(78)};height:${px(15)}}
      .nav{height:${px(54)};display:flex;align-items:center;justify-content:center;position:relative;font-size:${px(20)};font-weight:600;border-bottom:1px solid #e1e1e1}
      .back{position:absolute;left:${px(18)};font-size:${px(18)}}
      .grp{margin-top:${px(14)};background:#FFFFFF}
      .row{height:${px(64)};padding:0 ${px(20)};display:flex;align-items:center;justify-content:space-between;font-size:${px(19)};position:relative}
      .row+.row::before{content:"";position:absolute;left:${px(20)};right:0;top:0;height:1px;background:#E5E5E5}
      .row.hi{background:${safe ? '#ECFDF5' : '#FFF4F4'}}
      .sub{color:#7F7F7F;font-size:${px(17)}}
      .sw{position:relative;width:${px(62)};height:${px(36)};border-radius:999px;background:#E5E5E5;flex:none}
      .sw.on{background:#07C160}
      .knob{position:absolute;top:${px(3)};width:${px(30)};height:${px(30)};border-radius:50%;background:#fff;box-shadow:0 2px 5px rgba(0,0,0,.22)}
      .home{position:absolute;left:50%;bottom:${px(10)};transform:translateX(-50%);width:${px(148)};height:${px(6)};border-radius:999px;background:#191919;opacity:.82}
      .board{flex:1;display:flex;flex-direction:column;gap:${px(26)}}
      .crumb{display:inline-flex;align-self:flex-start;padding:${px(10)} ${px(22)};border-radius:999px;font-size:${px(22)};font-weight:700;
        background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.16);color:#e2e8f0}
      .h1{font-size:${px(68)};font-weight:900;line-height:1.18;letter-spacing:-0.02em}
      .h1 em{font-style:normal;color:${safe ? '#34d399' : '#fb7185'}}
      .grid{display:grid;grid-template-columns:repeat(5,1fr);gap:${px(16)};padding:${px(24)};border-radius:${px(28)};
        background:rgba(15,23,42,.58);border:2px solid ${safe ? 'rgba(7,193,96,.55)' : 'rgba(250,81,81,.45)'}}
      .tile{position:relative;height:${px(140)};border-radius:${px(16)};overflow:hidden;display:flex;align-items:center;justify-content:center}
      .tile-blur{position:absolute;inset:0;background:rgba(6,16,12,.72)}
      .tag-num{position:relative;z-index:2;font-size:${px(20)};font-weight:800;color:rgba(255,255,255,.82)}
      .lock-dot{position:relative;z-index:2;font-size:${px(34)}}
      .foot{display:flex;align-items:center;justify-content:space-between;padding:${px(18)} ${px(26)};border-radius:${px(18)};
        background:${safe ? 'rgba(7,193,96,.18)' : 'rgba(250,81,81,.16)'};border:1px solid ${safe ? 'rgba(7,193,96,.48)' : 'rgba(250,81,81,.45)'};font-size:${px(26)};font-weight:700}
    `,
    html: `<div class="stage">
      <div class="phone-wrap"><div class="btn-l"></div><div class="btn-r"></div>
        <div class="phone"><div class="screen">
          <div class="st"><span>9:41</span><div class="isl"></div><div class="ico">${STATUS_SVG}</div></div>
          <div class="nav"><span class="back">‹ 朋友权限</span><span>朋友圈</span></div>
          <div class="grp">
            <div class="row"><span>不让他（她）看</span><span class="sub">›</span></div>
            <div class="row"><span>不看他（她）</span><span class="sub">›</span></div>
          </div>
          <div class="grp">
            <div class="row"><span>允许朋友查看朋友圈的范围</span><span class="sub">最近半年 ›</span></div>
            <div class="row hi"><span>允许陌生人查看十条朋友圈</span><div class="sw${safe ? '' : ' on'}" data-lt-id="wx-moments-sw"><i class="knob" style="left:${px(29 - 26 * offP)}"></i></div></div>
          </div>
          <div class="home"></div>
        </div></div>
      </div>
      <div class="board">
        <div class="crumb">${esc(L.crumb)}</div>
        <div class="h1">${esc(safe ? L.doneTitle : L.warnTitle)} <em>${esc(safe ? L.doneEm : L.warnEm)}</em></div>
        <div class="grid">${tiles}</div>
        <div class="foot"><span>${esc(safe ? L.doneFoot : L.warnFoot)}</span><span>${safe ? '✓ 已收紧' : '⚠ 默认暴露'}</span></div>
      </div>
    </div>`,
  };
}
```
