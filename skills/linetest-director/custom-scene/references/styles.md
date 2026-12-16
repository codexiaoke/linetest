# 高质感视觉风格库与镜头语法（2026 创意舞台配方）

告别「黑底 + 发光圆圈 + 匀速淡入」的 AI 审美舒适区，告别「纯 `canvas2d` 徒手画简笔画」的廉价线条感，也**严禁把一条片子拼成「黑底 → 刺眼亮黄 → 白板 → 纯黑」的色板频闪**。

**黄金视觉铁律：整条片子先锁死「一套统一的视觉世界观（Color Bible）」**——1 套克制底色 + 1 个主强调色 + 最多 1 个辅色。**正常按 4–7 幕拆成独立主画轨片段**，以 **`html` 创意舞台为主力**（精细中文排版、多层实体纸卡投影、拟真手机/银行弹窗、微距档案荧光笔扫证），在真正需要高密度节点关系网或动态曲线的章节切 **`canvas2d`**，立体空间切 **`three`**，整片共享同一套底色与字体规范，质感与可编辑性双赢。

---

## 风格 0（首选基座）：统一暖纸白编辑舞台（多幕 `html` 主力 + 关系网幕 `canvas2d` 混编）

参考顶级编辑科普美学（哑光暖纸白 `#f2efe8` + 细微点阵 + 炭墨 `#1c1c1e` + 朱红点睛 `#d9422b` + 暖赭 `#c48b28` + 柔炭黑胶囊字幕 `subtitleStyle: 'pill'`）。**每一幕作为独立片段落轨（6–15 秒）**，靠 `html` 原生排版、真实实体卡片阴影、拟真手机界面/微距证据纸卡和 `cameraSequence` 局部特写推拉营造杂志级成片质感（绝不用 `canvas2d` 硬画简笔画银行卡或信封！）。

```ts
// 示例：第 1 幕（html 独立片段，8 秒）——拟真手机银行转账弹窗 + 朱红印章冲击 + 局部聚焦推近
export function renderFrame(ctx) {
  const { timeSec: t, motion } = ctx;
  const popToast = motion.springPop(t, 1.4, { stiffness: 260, damping: 18 });
  const stampIn = motion.springPop(t, 3.2, { stiffness: 320, damping: 16 });
  const dim = motion.spotlightDim(t, 3.1, 8.0, { dimOpacity: 0.28, rampSec: 0.25 });

  // 镜头先居中稳住，印章砸下时干净推进聚焦，停顿期 x/y 锁死绝对居中不微漂
  const camera = motion.cameraSequence(t, [
    { at: 0, x: 0.5, y: 0.46, zoom: 1.0 },
    { at: 3.0, x: 0.5, y: 0.46, zoom: 1.0 },
    { at: 3.55, x: 0.5, y: 0.44, zoom: 1.12, ease: 'easeOutCubic' },
    { at: 8.0, x: 0.5, y: 0.44, zoom: 1.12 },
  ]);

  const toastStyle =
    popToast > 0.01
      ? `opacity:${Math.min(1, popToast * 1.5)};transform:translateY(${((1 - popToast) * 24).toFixed(1)}px) scale(${(0.94 + 0.06 * popToast).toFixed(3)})`
      : 'opacity:0;transform:translateY(24px) scale(0.94)';
  const stampStyle =
    stampIn > 0.01
      ? `opacity:${Math.min(1, stampIn * 1.8)};transform:rotate(-8deg) scale(${(1.45 - 0.45 * stampIn).toFixed(3)})`
      : 'opacity:0;transform:rotate(-8deg) scale(1.45)';

  return {
    camera,
    css: `
      .stage{position:relative;width:100%;height:100%;background:#f2efe8;
        background-image:radial-gradient(rgba(28,28,30,0.095) 1.4px,transparent 1.4px);
        background-size:40px 40px;display:flex;align-items:center;justify-content:center;
        padding-bottom:120px;font-family:-apple-system,"PingFang SC","Noto Sans SC",sans-serif;color:#1c1c1e}
      .shell{position:relative;width:760px;background:#fffdf8;border-radius:26px;padding:42px 46px;
        border:1px solid rgba(28,28,30,0.1);
        box-shadow:0 30px 70px rgba(45,35,20,0.14),0 6px 18px rgba(45,35,20,0.06)}
      .eyebrow{font-size:20px;letter-spacing:0.12em;color:#7a7265;font-weight:700;margin-bottom:14px}
      .row{display:flex;justify-content:space-between;align-items:baseline;padding:18px 0;
        border-bottom:1px dashed rgba(28,28,30,0.14)}
      .amt{font-size:76px;font-weight:900;letter-spacing:-0.03em;font-variant-numeric:tabular-nums}
      .meta{font-size:26px;color:#5a544a;font-weight:600}
      .alert{margin-top:26px;padding:22px 26px;border-radius:16px;background:#fdf1ee;
        border:1.5px solid rgba(217,66,43,0.34);color:#b13320;font-size:28px;font-weight:800;
        display:flex;align-items:center;justify-content:space-between}
      .stamp{position:absolute;right:40px;top:34px;padding:10px 24px;border-radius:10px;
        border:5px solid #d9422b;color:#d9422b;font-size:36px;font-weight:900;letter-spacing:0.08em;
        background:rgba(255,253,248,0.92);box-shadow:0 10px 24px rgba(217,66,43,0.18)}
    `,
    html: `<div class="stage">
      <div class="shell">
        <div style="opacity:${dim}">
          <div class="eyebrow">MOBILE BANKING · 房租转账</div>
          <div class="row"><span class="meta">收款人 · 房东</span><span class="meta">当日第 1 笔</span></div>
          <div class="row"><span class="amt">¥ 4,800</span><span class="meta">卡内余额充足</span></div>
        </div>
        <div class="alert" style="${toastStyle}">
          <span>已超出单日非柜面转账限额</span><span>无法支付</span>
        </div>
        <div class="stamp" style="${stampStyle}">交易拦截</div>
      </div>
    </div>`,
  };
}
```

> **何时用真无限画布（`canvas2d`）**：只在**单个需要表达全局空间结构关联的章节**（例如“从单笔转账拉远看到 70 个关联账户的红线资金网”）里使用大画布空间漫游，所有节点必须真实共存在同一空间并有连线，拉远能看见全局拓扑；**切忌用“把上一站淡出、隔 2500px 空白再淡入下一站”的假位移去冒充无限画布**。

---

## 七种高频镜头语法（替代「干等元素淡入」）

| 语法             | 做法                                                                                           | 适用时机                           |
| ---------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------- |
| **聚焦推拉**     | `html` 舞台用 `cameraSequence` 在关键结论落位时干净推进 `1.0 → 1.15` + `spotlightDim` 压暗周边 | 手机弹窗、证据卡片、单点爆发       |
| **鼠标选框**     | `html` 运行时用 `pointerPath` 移到关键词卡片并框选/点击，配合 `click` 音效                     | 强调概念、拆解界面/工具/工作流     |
| **荧光笔扫证**   | 焦点纸面从左到右展开克制暖赭荧光条（`rgba(212,160,42,0.34)`）+ `marker` 音效                   | 论文出处、法条、新闻原文、实锤证据 |
| **空间嵌套拉远** | `canvas2d` 章节内从局部节点（`zoom: 1.8`）拉远到真实共存的 70+ 节点关系网全貌 + `whoosh`       | 从一笔转账/一条消息炸出整张关系网  |
| **让位对比卡**   | 原画面缩小左移让位（保留完整上下文），右侧弹入新证据/反例卡 + `paper_flip`                     | 拆解前后对比、原方案 vs 新方案     |
| **红笔涂改重写** | 手绘斜红线划掉旧结论/误区，旁边弹性弹出正确结论（出场前 `opacity: 0`）+ `marker` / `stamp`     | 辟谣、打破直觉误区、纠正认知       |
| **聚光灯压暗**   | 用 `motion.spotlightDim` 把无关节点压到 `0.16–0.20` 透明度，焦点节点变红或提亮                 | 揪出异常账户、锁定核心瓶颈         |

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

---

## 风格 7：高拟真仿真手机与移动端教程演播室（`portrait_mobile_drama` · 9:16 与 16:9 `html` + 仿真手机 + `touch` 触控）

专攻手机技巧、系统设置、App 功能演示与实用避坑类短视频/横屏评测。**必须呈现高质感仿真手机（📱）+ 贴合目标 App 原生规范的真实界面（绝不能删掉手机画抽象卡片，也绝不能缩壳居中空荡荡复读 + 灰条骨架屏 + PC 黑鼠标）！**

- **9:16 竖屏文法**：① 深色演播室仿真手机强钩子开场（锁屏通知弹窗或核心后果极特写 + 醒目主标题） → ② 大比例仿真手机（76–82% 屏宽，钛金属中框 + 灵动岛 + SVG 状态栏 + 按目标 App 真实色板与控件还原的界面 + 原生横向推页） → ③ `pointerStyle: 'touch'` + `camera` 推镜 1.45–1.75x 操作关键控件，完成瞬间机身外围氛围光由警示色翻转为安全达成色 → ④ 截屏速查卡收尾。
- **16:9 横屏（`1920×1080`）双栏演播室文法（严禁单只竖手机孤立居中留大片黑边！）**：
  - 采用**非对称双栏舞台**：一侧放精致 `19.5:9` 钛金属仿真手机（宽约 `416–436px` × 高 `828–838px`，`top: 46px`，底边严格停在 `884px` 以上给底部 18% 字幕留足空间，**必须显式返回 `pointerStyle: 'touch'`**）；另一侧（约 `1140px` 宽）做**实时联动叙事舞台**（大字标题 + 随点击高亮的路径面包屑 + 与手机状态同一帧联动的后果对比或进度看板）；
  - **相邻两幕左右互换机位**（如左机右演 ↔ 右机左演交替），操作关键控件时 `camera` 向手机一侧平滑推镜到 `1.38–1.55x`，结尾用 **16:9 横向多栏 Bento 速查板**吃满宽银幕！

完整可改用的 9:16 与 16:9 通用仿真手机代码配方见 `read_skill(name: 'ui-replica', file: 'recipes.md')` 第 3–4 节（按具体 App 主题替换色板、图标、层级和 `props` 文案即可）；9:16 精简骨架如下：

```ts
// 9:16 通用仿真手机 + 原生移动端开关页 + camera 推镜特写骨架（html 运行时 + touch 触控）
export function pointerPath() {
  return [
    { at: 0.35, x: 0.72, y: 0.62 },
    { at: 1.55, target: 'demo-toggle' },
    { at: 1.72, target: 'demo-toggle', click: true },
  ];
}

export function renderFrame(ctx) {
  const { timeSec: t, width, motion, props } = ctx;
  const s = width / 1080;
  const since = ctx.ui.since('demo-toggle');
  const offP = since >= 0.08 ? motion.ease('easeOutCubic', motion.clamp((since - 0.08) / 0.2)) : 0;
  const safe = offP > 0.5;
  const accent = String(props.accentColor ?? '#34C759');
  const navBack = String(props.navBack ?? '设置');
  const navTitle = String(props.navTitle ?? '通知与权限');
  const sectionLabel = String(props.sectionLabel ?? '后台推送');
  const targetRow = String(props.targetRow ?? '后台实时同步');
  return {
    pointerStyle: 'touch',
    // 中景交代完整仿真手机 → 点击前平滑推进至目标开关行大特写 → 操作完微微拉回展现安全绿光
    camera: motion.cameraSequence(t, [
      { at: 0, x: 0.5, y: 0.46, zoom: 1 },
      { at: 1.0, x: 0.5, y: 0.46, zoom: 1 },
      { at: 1.55, x: 0.54, y: 0.47, zoom: 1.48, ease: 'easeInOutCubic' },
      { at: 2.8, x: 0.54, y: 0.47, zoom: 1.48 },
      { at: 3.4, x: 0.5, y: 0.46, zoom: 1.05, ease: 'easeOutCubic' },
    ]),
    css: `
      .stage{position:relative;width:100%;height:100%;display:flex;flex-direction:column;align-items:center;padding-top:${108 * s}px;
        background:${safe ? 'radial-gradient(circle at 50% 38%,#0f3d2b,#090d0c 72%)' : 'radial-gradient(circle at 50% 38%,#3d1518,#0c0a0b 72%)'};
        font-family:-apple-system,"PingFang SC",sans-serif;overflow:hidden}
      .top-title{font-size:${60 * s}px;font-weight:900;color:#fff;margin-bottom:${24 * s}px;letter-spacing:-0.02em}
      .phone{position:relative;width:${820 * s}px;height:${1260 * s}px;padding:${18 * s}px;border-radius:${72 * s}px;
        background:linear-gradient(145deg,#474b52,#181a1e 35%,#2d3138 72%,#131518);
        box-shadow:0 ${34 * s}px ${90 * s}px rgba(0,0,0,.68),0 0 ${70 * s}px ${safe ? 'rgba(52,199,89,.32)' : 'rgba(239,68,68,.32)'}}
      .screen{position:relative;width:100%;height:100%;border-radius:${54 * s}px;background:#F2F2F7;overflow:hidden;color:#111827;display:flex;flex-direction:column}
      .status{height:${76 * s}px;padding:${18 * s}px ${44 * s}px 0;display:flex;align-items:center;justify-content:space-between;font-size:${26 * s}px;font-weight:700;position:relative}
      .island{position:absolute;left:50%;top:${18 * s}px;transform:translateX(-50%);width:${210 * s}px;height:${52 * s}px;border-radius:999px;background:#0a0a0c}
      .app-nav{height:${88 * s}px;display:flex;align-items:center;justify-content:center;position:relative;font-size:${34 * s}px;font-weight:600;border-bottom:1px solid #e2e2e7}
      .app-back{position:absolute;left:${28 * s}px;font-size:${30 * s}px;font-weight:500;color:#111827}
      .sec{padding:${26 * s}px ${32 * s}px ${14 * s}px;font-size:${26 * s}px;color:#6B7280}
      .group{background:#FFFFFF}
      .row{height:${108 * s}px;padding:0 ${32 * s}px;display:flex;align-items:center;justify-content:space-between;font-size:${34 * s}px;position:relative}
      .row+.row::before{content:"";position:absolute;left:${32 * s}px;right:0;top:0;height:1px;background:#E5E5EA}
      .row.focus{background:${safe ? '#ECFDF5' : '#FFF5F5'}}
      .sw{position:relative;width:${106 * s}px;height:${62 * s}px;border-radius:999px;background:${safe ? '#E5E5EA' : accent}}
      .sw.on{background:${accent}}
      .knob{position:absolute;top:${4 * s}px;left:${(48 - 44 * offP) * s}px;width:${54 * s}px;height:${54 * s}px;border-radius:50%;background:#fff;box-shadow:0 ${3 * s}px ${8 * s}px rgba(0,0,0,.22)}
      .sw.on .knob{left:${48 * s}px}
      .home{position:absolute;left:50%;bottom:${18 * s}px;transform:translateX(-50%);width:${260 * s}px;height:${10 * s}px;border-radius:999px;background:#111827;opacity:.82}
    `,
    html: `<div class="stage">
      <div class="top-title">${safe ? String(props.doneTitle ?? '已关闭该项开关') : String(props.warnTitle ?? '建议按需检查此开关')}</div>
      <div class="phone"><div class="screen">
        <div class="status"><span>9:41</span><div class="island"></div><span>5G · 100%</span></div>
        <div class="app-nav"><span class="app-back">‹ ${navBack}</span><span>${navTitle}</span></div>
        <div class="sec">${sectionLabel}</div>
        <div class="group">
          <div class="row"><span>基础提醒</span><div class="sw on"><i class="knob"></i></div></div>
          <div class="row focus"><span>${targetRow}</span><div class="sw" data-lt-id="demo-toggle"><i class="knob"></i></div></div>
          <div class="row"><span>静默时段</span><div class="sw"><i class="knob" style="left:${4 * s}px"></i></div></div>
        </div>
        <div class="home"></div>
      </div></div>
    </div>`,
  };
}
```
