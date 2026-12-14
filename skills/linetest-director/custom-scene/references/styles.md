# 高质感视觉风格库与镜头语法（2026 创意舞台配方）

告别「黑底 + 发光圆圈 + 匀速淡入」的 AI 审美舒适区，也**严禁把一条片子拼成「黑底 → 刺眼亮黄 → 白板 → 纯黑」的色板频闪**。

**黄金视觉铁律：整条片子先锁死「一套统一的视觉世界观（Color Bible）」**——1 套克制底色 + 1 个主强调色 + 最多 1 个辅色。优先采用 **「无限哑光编辑纸白世界（一镜到底）」**（下文配方 0）或 **「统一电影暗调世界」**，用**连续空间镜头摇移、局部聚光、材质景深与手绘笔触**来推进节奏，而不是靠换色板和罐头甩镜硬切。

---

## 风格 0（首选）：无限哑光编辑纸白世界（`infinite_editorial_paper` · `canvas2d` 一镜到底）

参考顶级编辑科普美学（哑光暖纸白 `#f2efe8` + 细点阵 + 炭墨 `#1c1c1e` + 朱红点睛 `#d9422b` + 暖赭 `#c48b28` + 柔炭黑胶囊字幕 `subtitleStyle: 'pill'`）。把全片 4–6 个章节铺在同一张 `8400×3600` 纸桌上，**相邻区域中心水平间距 ≥ `2400px`、垂直间距 ≥ `1400px`（保证任何停靠或拉远帧的边缘绝不切出隔壁半截卡片或残字）**，用虚线路径连接，靠归一化 `cameraSequence` 一步精准落死居中、零罐头转场，并可用 `env.assets.loadImage` 把定制插画/实拍图以真实投影与 3D 图钉钉在纸面上。

```ts
const WORLD_W = 8400;
const WORLD_H = 3600;

export async function setup(env) {
  // 可选：加载通过生图插件或素材库导入的无字主图
  // const hero = await env.assets.loadImage('asset-hero');
  return {};
}

export function renderFrame(ctx, state) {
  const { ctx2d: g, clear, width: W, height: H, timeSec: t, motion } = ctx;
  const s = W / 1920;
  // 铁律：大世界坐标必须归一化到 [0,1] 传入 cameraSequence；
  // 讲解停顿期 x/y 锁死绝对居中不微漂；相邻区域中心水平间距 ≥ 2400px 防止边缘串框！
  const kf = (at, wx, wy, zoom, ease) => ({
    at,
    x: wx / WORLD_W,
    y: wy / WORLD_H,
    zoom,
    ...(ease ? { ease } : {}),
  });
  const camN = motion.cameraSequence(t, [
    kf(0, 1200, 620, 1.0),
    kf(7.5, 1200, 620, 1.0), // 停顿期绝对锁死居中，不慢蹭
    kf(8.6, 3800, 620, 1.0, 'easeInOutCubic'), // 间距 2600px，一步精准滑到第 2 区正中且边缘零串框
    kf(16.0, 3800, 620, 1.0),
  ]);
  const camX = camN.x * WORLD_W;
  const camY = camN.y * WORLD_H;

  clear('#f2efe8');
  g.save();
  g.translate(W * 0.5, H * 0.5);
  g.scale(camN.zoom * s, camN.zoom * s);
  g.translate(-camX, -camY);

  // 世界坐标点阵（随镜头真实移动）
  const step = 44;
  const hw = (W / (camN.zoom * s)) * 0.56;
  const hh = (H / (camN.zoom * s)) * 0.56;
  g.fillStyle = 'rgba(28, 28, 30, 0.085)';
  for (let x = Math.floor((camX - hw) / step) * step; x <= camX + hw; x += step) {
    for (let y = Math.floor((camY - hh) / step) * step; y <= camY + hh; y += step) {
      g.fillRect(x - 1.5, y - 1.5, 3, 3);
    }
  }

  // 未到节拍的结论严格保持 opacity = 0（零半透明鬼影剧透）
  const reveal = motion.springPop(t, 3.2);
  if (reveal > 0.01) {
    g.save();
    g.globalAlpha = Math.min(1, reveal * 1.6);
    g.fillStyle = '#d9422b';
    g.font = '900 56px -apple-system, "PingFang SC", sans-serif';
    g.fillText('核心结论只在讲到时干净弹出', 840, 560 + (1 - reveal) * 24);
    g.restore();
  }
  g.restore();
}
```

---

## 七种高频镜头语法（替代「干等元素淡入」）

| 语法             | 做法                                                                                         | 适用时机                               |
| ---------------- | -------------------------------------------------------------------------------------------- | -------------------------------------- |
| **无限画布滑移** | 同一张连续纸白/暗调大画布上用 `cameraSequence` 一步精准滑移居中 + 虚线导引 + 轻 `paper_flip` | 多节拍连续讲解，彻底替代割裂的罐头甩镜 |
| **鼠标选框**     | `html` 运行时用 `pointerPath` 移到关键词卡片并框选/点击，配合 `click` 音效                   | 强调概念、拆解界面/工具/工作流         |
| **荧光笔扫证**   | 焦点纸面从左到右展开克制暖赭荧光条（`rgba(212,160,42,0.34)`）+ `marker` 音效                 | 论文出处、法条、新闻原文、实锤证据     |
| **嵌套拉远**     | `cameraSequence` 从局部特写（`zoom: 1.8`）平滑拉远到全局（`zoom: 0.9`）+ 轻 `whoosh`         | 从一笔转账/一条消息炸出整张关系网      |
| **让位对比卡**   | 原画面缩小左移让位（保留完整上下文），右侧弹入新证据/反例卡 + `paper_flip`                   | 拆解前后对比、原方案 vs 新方案         |
| **红笔涂改重写** | 手绘斜红线划掉旧结论/误区，旁边弹性弹出正确结论（出场前 `opacity: 0`）+ `marker` / `stamp`   | 辟谣、打破直觉误区、纠正认知           |
| **聚光灯压暗**   | 用 `motion.spotlightDim` 把无关节点压到 `0.16–0.20` 透明度，焦点节点变红或提亮               | 揪出异常账户、锁定核心瓶颈             |

---

## 风格 1：实体白板与图钉纸卡（`whiteboard_cork` · `html` 运行时）

暖白点阵桌面 + 倾斜实体纸卡 + 柔和物理投影 + 红蓝图钉 + 手绘红笔划掉与圈选 + 自动推拉镜头。适合逻辑拆解、工作流演示、概念对比、产品介绍。

```ts
export function pointerPath() {
  return [
    { at: 0.35, x: 0.82, y: 0.78 },
    { at: 1.05, target: 'focus-card' },
    { at: 1.25, target: 'focus-card', click: true },
  ];
}

export function renderFrame(ctx) {
  const { timeSec, width, motion, props } = ctx;
  const s = width / 1920;
  const title = String(props.title ?? '为什么不能只看收款笔数？');
  const oldLabel = String(props.oldLabel ?? '笔数多 = 有问题');
  const newLabel = String(props.newLabel ?? '看资金绕路汇合');
  const note = String(props.note ?? '每笔能对上订单，就说得通');

  const cardIn = motion.springPop(timeSec, 0.15);
  const strikeP = motion.ease('easeOutCubic', motion.segment(timeSec, 1.35, 1.85));
  const badgeIn = motion.springPop(timeSec, 1.9);
  const camera = motion.cameraSequence(timeSec, [
    { at: 0, x: 0.5, y: 0.5, zoom: 1 },
    { at: 1.15, x: 0.5, y: 0.5, zoom: 1 },
    { at: 1.85, x: 0.56, y: 0.46, zoom: 1.18, ease: 'easeInOutCubic' },
    { at: 3.4, x: 0.56, y: 0.46, zoom: 1.18 },
    { at: 4.1, x: 0.5, y: 0.5, zoom: 1, ease: 'easeInOutCubic' },
  ]);

  return {
    camera,
    html: `<div class="board">
      <div class="header">${title}</div>
      <div class="card left" style="transform:translateY(${(1 - cardIn) * 60 * s}px) rotate(-2.2deg) scale(${0.92 + 0.08 * cardIn})">
        <span class="pin red"></span>
        <div class="tag">直觉误区</div>
        <div class="strike-wrap">
          <span class="big">${oldLabel}</span>
          <span class="strike" style="width:${Math.round(strikeP * 106)}%"></span>
        </div>
        <p class="sub">${note}</p>
      </div>
      <div class="card right" data-lt-id="focus-card" style="transform:translateY(${(1 - badgeIn) * 70 * s}px) rotate(1.8deg) scale(${0.88 + 0.12 * badgeIn});opacity:${Math.min(1, badgeIn * 1.4)}">
        <span class="pin blue"></span>
        <div class="tag accent">关键判据</div>
        <div class="big ink">${newLabel}</div>
      </div>
    </div>`,
    css: `
      .board{position:relative;width:100%;height:100%;background:#f7f5f0;
        background-image:radial-gradient(rgba(30,41,59,.13) ${1.4 * s}px,transparent ${1.4 * s}px);
        background-size:${32 * s}px ${32 * s}px;font-family:-apple-system,"PingFang SC",sans-serif;color:#18181b;overflow:hidden}
      .header{position:absolute;top:${84 * s}px;left:${110 * s}px;font-size:${52 * s}px;font-weight:800;letter-spacing:-0.02em}
      .card{position:absolute;top:${245 * s}px;width:${720 * s}px;padding:${54 * s}px ${56 * s}px;background:#fffefb;
        border:${2 * s}px solid rgba(24,24,27,.1);border-radius:${16 * s}px;
        box-shadow:0 ${24 * s}px ${60 * s}px rgba(15,23,42,.13),0 ${4 * s}px ${12 * s}px rgba(15,23,42,.06)}
      .left{left:${110 * s}px}
      .right{right:${110 * s}px;top:${295 * s}px;border-color:rgba(217,119,6,.35)}
      .pin{position:absolute;top:${-13 * s}px;left:50%;width:${26 * s}px;height:${26 * s}px;border-radius:50%;
        box-shadow:0 ${6 * s}px ${12 * s}px rgba(0,0,0,.28),inset 0 ${-4 * s}px ${6 * s}px rgba(0,0,0,.25)}
      .pin.red{background:radial-gradient(circle at 35% 30%,#ff7b72,#dc2626)}
      .pin.blue{background:radial-gradient(circle at 35% 30%,#60a5fa,#2563eb)}
      .tag{display:inline-block;padding:${8 * s}px ${18 * s}px;border-radius:${8 * s}px;background:#18181b;color:#fff;
        font-size:${22 * s}px;font-weight:700;margin-bottom:${26 * s}px}
      .tag.accent{background:#d97706}
      .strike-wrap{position:relative;display:inline-block}
      .big{font-size:${54 * s}px;font-weight:800;line-height:1.22}
      .big.ink{color:#b45309}
      .strike{position:absolute;left:-3%;top:50%;height:${10 * s}px;background:#dc2626;border-radius:${6 * s}px;
        transform:rotate(-2.5deg)}
      .sub{margin:${24 * s}px 0 0;font-size:${28 * s}px;color:#52525b;line-height:1.5}
    `,
  };
}
```

---

## 风格 2：微距档案与荧光笔浅景深（`macro_document` · `html` 运行时）

真实报告/白皮书/法条纸面，周围背景 `filter: blur(...)` 虚化制造微距景深，暖黄荧光笔逐行刷出重点，黑底金字引语贴纸斜着砸入。适合案例出处、法律依据、论文实锤、权威背书。

```ts
export function renderFrame(ctx) {
  const { timeSec, width, motion, props } = ctx;
  const s = width / 1920;
  const docSource = String(props.source ?? '《中华人民共和国反电信网络诈骗法》第十八条');
  const blurTop = String(props.blurTop ?? '银行业金融机构、非银行支付机构应当建立完善风险防控机制');
  const focusDate = String(props.focusDate ?? '第十八条');
  const focusLine = String(props.focusLine ?? '银行和支付平台可以进一步核实交易情况');
  const sticker = String(props.sticker ?? '“图谱给线索，核实看证据”');

  const hl1 = motion.ease('easeOutCubic', motion.segment(timeSec, 0.35, 0.95));
  const hl2 = motion.ease('easeOutCubic', motion.segment(timeSec, 0.95, 1.75));
  const stickerPop = motion.springPop(timeSec, 1.85);
  const camera = motion.cameraSequence(timeSec, [
    { at: 0, x: 0.48, y: 0.48, zoom: 1.04 },
    { at: 1.6, x: 0.52, y: 0.5, zoom: 1.12, ease: 'easeInOutCubic' },
    { at: 4.5, x: 0.54, y: 0.51, zoom: 1.15, ease: 'linear' },
  ]);

  return {
    camera,
    html: `<div class="paper">
      <div class="paper-sheet">
        <div class="doc-meta">${docSource}</div>
        <div class="blur-line">${blurTop}</div>
        <div class="focus-block">
          <span class="hl-wrap date"><span class="hl" style="width:${Math.round(hl1 * 100)}%"></span><b>${focusDate}</b></span>
          <div class="focus-text">
            <span class="hl-wrap"><span class="hl" style="width:${Math.round(hl2 * 100)}%"></span><span>${focusLine}</span></span>
          </div>
        </div>
        <div class="blur-line bottom">对异常账户和可疑交易依法采取核查与风险提示措施，保护资金安全。</div>
        <div class="sticker" style="transform:rotate(-2.2deg) scale(${0.75 + 0.25 * stickerPop});opacity:${Math.min(1, stickerPop * 1.5)}">${sticker}</div>
      </div>
    </div>`,
    css: `
      .paper{position:relative;width:100%;height:100%;background:radial-gradient(circle at 50% 42%,#f4f1ea 0%,#d7d1c5 100%);
        font-family:"Songti SC","Noto Serif SC",Georgia,serif;color:#111827;overflow:hidden}
      .paper-sheet{position:absolute;inset:${56 * s}px ${120 * s}px;padding:${90 * s}px ${110 * s}px;background:#faf8f3;
        transform:rotate(-1.2deg);box-shadow:0 ${30 * s}px ${80 * s}px rgba(15,23,42,.22)}
      .doc-meta{font-family:-apple-system,"PingFang SC",sans-serif;font-size:${24 * s}px;color:#78716c;letter-spacing:0.06em;margin-bottom:${36 * s}px}
      .blur-line{font-size:${40 * s}px;color:#374151;filter:blur(${4.2 * s}px);opacity:.62;line-height:1.6}
      .blur-line.bottom{margin-top:${44 * s}px;filter:blur(${5 * s}px);opacity:.5}
      .focus-block{margin:${48 * s}px 0 0}
      .hl-wrap{position:relative;display:inline-block;padding:${4 * s}px ${14 * s}px}
      .hl-wrap > span:last-child, .hl-wrap > b{position:relative;z-index:1}
      .hl{position:absolute;left:0;top:${8 * s}px;bottom:${4 * s}px;background:#fde047;z-index:0;border-radius:${4 * s}px}
      .date{font-family:-apple-system,"PingFang SC",sans-serif;font-size:${34 * s}px;font-weight:800;margin-bottom:${20 * s}px}
      .focus-text{font-family:-apple-system,"PingFang SC",sans-serif;font-size:${56 * s}px;font-weight:900;line-height:1.35}
      .sticker{display:inline-block;margin-top:${56 * s}px;padding:${18 * s}px ${36 * s}px;background:#0f172a;color:#facc15;
        font-family:-apple-system,"PingFang SC",sans-serif;font-size:${44 * s}px;font-weight:900;
        box-shadow:0 ${18 * s}px ${40 * s}px rgba(0,0,0,.28)}
    `,
  };
}
```

---

## 风格 3：拟真屏幕与现场钩子（`live_screen` · `html` 运行时）

用于开场前 3 秒把观众一秒拽进真实场景：手机转账通知、微信气泡、银行流水弹窗或复古 CRT 监视屏。自带时间码、微弱玻璃反光与真实消息弹入节奏。

```ts
export function renderFrame(ctx) {
  const { timeSec, width, motion, props } = ctx;
  const s = width / 1920;
  const timeText = String(props.timeText ?? '02:47');
  const alertTitle = String(props.alertTitle ?? '转账成功 · 异常预警');
  const amount = String(props.amount ?? '£ 12,800');
  const detail = String(props.detail ?? '一笔被骗的转账，3 分钟后拆向 7 个账户');
  const counter = Math.round(
    motion.lerp(1, 70, motion.ease('easeOutExpo', motion.segment(timeSec, 1.2, 2.5))),
  );
  const pop1 = motion.springPop(timeSec, 0.15);
  const pop2 = motion.springPop(timeSec, 1.05);
  const camera = motion.cameraSequence(timeSec, [
    { at: 0, x: 0.5, y: 0.44, zoom: 1.22 },
    { at: 1.0, x: 0.5, y: 0.44, zoom: 1.22 },
    { at: 1.8, x: 0.5, y: 0.5, zoom: 1.0, ease: 'easeOutExpo' },
  ]);

  return {
    camera,
    html: `<div class="stage">
      <div class="crt">
        <div class="top-bar"><span class="dot"></span><span>CASE LOG · ${timeText}</span></div>
        <div class="notif" style="transform:translateY(${(1 - pop1) * 50 * s}px) scale(${0.9 + 0.1 * pop1})">
          <div class="notif-head">${alertTitle}</div>
          <div class="amount">${amount}</div>
          <div class="desc">${detail}</div>
        </div>
        <div class="burst" style="opacity:${Math.min(1, pop2 * 1.4)};transform:scale(${0.82 + 0.18 * pop2})">
          <span class="num">${counter}+</span>
          <span class="unit">关联活跃账户</span>
        </div>
      </div>
    </div>`,
    css: `
      .stage{position:relative;width:100%;height:100%;background:#07090d;display:flex;align-items:center;justify-content:center;
        font-family:-apple-system,"PingFang SC",sans-serif;color:#f8fafc}
      .crt{width:${1280 * s}px;height:${680 * s}px;border-radius:${34 * s}px;padding:${54 * s}px ${64 * s}px;
        background:radial-gradient(circle at 50% 25%,#131a26 0%,#090d14 78%);
        border:${3 * s}px solid rgba(148,163,184,.24);
        box-shadow:0 ${32 * s}px ${90 * s}px rgba(0,0,0,.75),inset 0 ${2 * s}px ${28 * s}px rgba(255,255,255,.06)}
      .top-bar{display:flex;align-items:center;gap:${14 * s}px;font-family:ui-monospace,monospace;font-size:${22 * s}px;
        color:#94a3b8;letter-spacing:0.12em;margin-bottom:${44 * s}px}
      .dot{width:${12 * s}px;height:${12 * s}px;border-radius:50%;background:#ef4444;box-shadow:0 0 ${14 * s}px #ef4444}
      .notif{padding:${38 * s}px ${44 * s}px;border-radius:${20 * s}px;background:rgba(30,41,59,.85);
        border:${2 * s}px solid rgba(239,68,68,.45);box-shadow:0 ${18 * s}px ${40 * s}px rgba(0,0,0,.45)}
      .notif-head{font-size:${24 * s}px;font-weight:700;color:#fca5a5;margin-bottom:${12 * s}px}
      .amount{font-size:${72 * s}px;font-weight:900;letter-spacing:-0.02em;color:#fff}
      .desc{margin-top:${12 * s}px;font-size:${28 * s}px;color:#cbd5e1}
      .burst{margin-top:${44 * s}px;display:flex;align-items:baseline;gap:${22 * s}px}
      .num{font-size:${112 * s}px;font-weight:900;color:#fb923c;line-height:1}
      .unit{font-size:${40 * s}px;font-weight:700;color:#e2e8f0}
    `,
  };
}
```

---

## 风格 4：高对比杂志撞色 MG（`editorial_mg` · `html` 运行时）

强编辑排版 + 大色块情绪切换（明快暖黄 / 象牙白 / 警报红）+ 巨型数字砸屏 + 双栏对比让位。适合数据冲击、反例对比（如早餐店 vs 异常汇流）、结论收锤。

```ts
export function renderFrame(ctx) {
  const { timeSec, width, motion, props } = ctx;
  const s = width / 1920;
  const leftTitle = String(props.leftTitle ?? '早餐店收款');
  const rightTitle = String(props.rightTitle ?? '被骗资金汇流');
  const leftItems = ['包子 ¥6 ✓', '豆浆 ¥4 ✓', '油条 ¥5 ✓'];
  const rightItems = ['受害人 A → 绕路转入', '受害人 B → 绕路转入', '全部流进同一账户 !'];
  const split = motion.ease('easeOutExpo', motion.segment(timeSec, 1.1, 1.75));
  const alertPop = motion.springPop(timeSec, 2.3);

  return {
    html: `<div class="mg">
      <div class="col warm" style="width:${motion.lerp(100, 50, split)}%">
        <div class="kicker">正常交易 · 订单对得上</div>
        <h2>${leftTitle}</h2>
        <ul>${leftItems
          .map((t, i) => {
            const p = motion.stagger(i, timeSec, 0.15, 0.18, 0.35, 'easeOutBack');
            return `<li style="opacity:${p};transform:translateX(${(1 - p) * -40 * s}px)">${t}</li>`;
          })
          .join('')}</ul>
      </div>
      <div class="col danger" style="width:${motion.lerp(0, 50, split)}%;opacity:${Math.min(1, split * 2)}">
        <div class="kicker red">异常聚集 · 必须核查</div>
        <h2>${rightTitle}</h2>
        <ul>${rightItems
          .map((t, i) => {
            const p = motion.stagger(i, timeSec, 1.5, 0.22, 0.35, 'easeOutBack');
            return `<li style="opacity:${p};transform:translateX(${(1 - p) * 40 * s}px)">${t}</li>`;
          })
          .join('')}</ul>
        <div class="stamp" style="transform:scale(${0.6 + 0.4 * alertPop}) rotate(-4deg);opacity:${Math.min(1, alertPop * 1.4)}">高风险团伙线索</div>
      </div>
    </div>`,
    css: `
      .mg{display:flex;width:100%;height:100%;font-family:-apple-system,"PingFang SC",sans-serif;overflow:hidden}
      .col{height:100%;padding:${100 * s}px ${76 * s}px;box-sizing:border-box;overflow:hidden}
      .warm{background:#fef3c7;color:#1c1917}
      .danger{background:#181016;color:#fef2f2;border-left:${4 * s}px solid #ef4444}
      .kicker{font-size:${24 * s}px;font-weight:800;letter-spacing:0.08em;color:#b45309;margin-bottom:${18 * s}px}
      .kicker.red{color:#f87171}
      h2{margin:0 0 ${42 * s}px;font-size:${64 * s}px;font-weight:900;white-space:nowrap}
      ul{list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:${24 * s}px}
      li{padding:${22 * s}px ${28 * s}px;border-radius:${14 * s}px;font-size:${32 * s}px;font-weight:700;white-space:nowrap}
      .warm li{background:#fffbeb;border:${2 * s}px solid #f59e0b;color:#78350f}
      .danger li{background:rgba(239,68,68,.14);border:${2 * s}px solid rgba(239,68,68,.45);color:#fecaca}
      .stamp{display:inline-block;margin-top:${42 * s}px;padding:${14 * s}px ${30 * s}px;border:${4 * s}px solid #ef4444;
        color:#ef4444;font-size:${34 * s}px;font-weight:900;border-radius:${10 * s}px}
    `,
  };
}
```

---

## 风格 5：强情绪视觉隐喻爆发（`emotional_metaphor` · `canvas2d` 运行时）

用于「单点裂变成失控星云 / 聚光灯压暗揪出异常子网」的高潮镜头。**核心不是静态画圆，而是三段动态镜头**：特写单一节点 → 猛然拉远炸出 70+ 关联节点 → `spotlightDim` 压暗普通节点、异常中转链爆红发亮！

```js
export function setup(env) {
  const rng = env.motion.createRng('fraud-burst-70');
  const hubs = [
    { x: 0.34, y: 0.46, label: '甲', hot: true },
    { x: 0.64, y: 0.46, label: '丙', hot: true },
  ];
  const nodes = [];
  for (let i = 0; i < 68; i++) {
    const hub = i < 34 ? hubs[0] : hubs[1];
    const angle = (i / 34) * Math.PI * 2 + rng.range(-0.18, 0.18);
    const radius = rng.range(0.11, 0.3);
    nodes.push({
      x: hub.x + Math.cos(angle) * radius * 0.9,
      y: hub.y + Math.sin(angle) * radius * 0.85,
      hubIndex: i < 34 ? 0 : 1,
      delay: rng.range(0.08, 0.55),
      hot: i % 9 === 0,
    });
  }
  return { hubs, nodes };
}

export function renderFrame(ctx, state) {
  const { ctx2d: g, clear, width: w, height: h, timeSec, motion } = ctx;
  const cam = motion.cameraSequence(timeSec, [
    { at: 0, x: 0.34, y: 0.46, zoom: 2.3 },
    { at: 0.9, x: 0.34, y: 0.46, zoom: 2.3 },
    { at: 2.1, x: 0.5, y: 0.47, zoom: 1.0, ease: 'easeOutExpo' },
    { at: 3.4, x: 0.5, y: 0.47, zoom: 1.0 },
    { at: 4.3, x: 0.5, y: 0.46, zoom: 1.28, ease: 'easeInOutCubic' },
  ]);
  const dimOthers = motion.spotlightDim(timeSec, 3.3, 6.0, { dimOpacity: 0.16, fadeSec: 0.35 });
  const burst = motion.ease('easeOutExpo', motion.segment(timeSec, 0.85, 2.4));

  clear('#070b14');
  g.save();
  g.translate(w * 0.5, h * 0.5);
  g.scale(cam.zoom, cam.zoom);
  g.translate(-w * cam.x, -h * cam.y);

  // 普通关联连线与外围节点
  for (const n of state.nodes) {
    const p = motion.clamp((burst - n.delay) / 0.45);
    if (p <= 0) continue;
    const hub = state.hubs[n.hubIndex];
    const nx = motion.lerp(hub.x, n.x, p) * w;
    const ny = motion.lerp(hub.y, n.y, p) * h;
    const alpha = n.hot ? 0.95 : dimOthers * 0.65;
    g.strokeStyle = n.hot ? `rgba(239,68,68,${alpha})` : `rgba(56,189,248,${alpha * 0.55})`;
    g.lineWidth = n.hot ? 2.6 : 1.2;
    g.beginPath();
    g.moveTo(hub.x * w, hub.y * h);
    g.lineTo(nx, ny);
    g.stroke();
    g.fillStyle = n.hot ? `rgba(248,113,113,${alpha})` : `rgba(125,211,252,${alpha})`;
    g.beginPath();
    g.arc(nx, ny, n.hot ? 7 : 4, 0, Math.PI * 2);
    g.fill();
  }

  // 核心中转主干（甲 -> 丙）爆红脉冲
  const linkP = motion.ease('easeOutCubic', motion.segment(timeSec, 1.35, 2.1));
  const [h0, h1] = state.hubs;
  g.strokeStyle = '#ef4444';
  g.shadowColor = '#ef4444';
  g.shadowBlur = 22;
  g.lineWidth = 6;
  g.beginPath();
  g.moveTo(h0.x * w, h0.y * h);
  g.lineTo(motion.lerp(h0.x, h1.x, linkP) * w, motion.lerp(h0.y, h1.y, linkP) * h);
  g.stroke();
  g.shadowBlur = 0;

  for (const hub of state.hubs) {
    g.fillStyle = '#181016';
    g.strokeStyle = '#f97316';
    g.lineWidth = 5;
    g.beginPath();
    g.arc(hub.x * w, hub.y * h, 36, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.fillStyle = '#fff';
    g.font = '800 30px sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(hub.label, hub.x * w, hub.y * h);
  }
  g.restore();
}
```

---

## 风格 6：2.5D 倾斜时间轴与架构舞台（`isometric_stage` · `three` 或 `html` 运行时）

利用 Three.js 空间景深与镜头推进展示「多层叠加 / 节点流转 / 立体对比」（已有 Three.js PBR 架构配方见同目录 `recipes.md` 第三节，调用 `read_skill(name: 'custom-scene', file: 'recipes.md')` 查看完整 Three.js 代码）。做时间轴/卡片层叠推进时，优先使用 `html` 的卡片层叠 + `cameraSequence`；需要真实光照、反光金属/玻璃块体和自由 3D 环绕时再用 `three`。
