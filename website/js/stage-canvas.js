/* global window, document, requestAnimationFrame */
(function () {
  'use strict';

  /**
   * 60fps 实时 Canvas 渲染引擎：
   * 1) Hero 顶部光学聚光束网格 + 6 枚磁吸视差角标；
   * 2) 工作台预览窗 4 幕成片动画（对齐《手冲咖啡为什么要先闷蒸》18.7s 生活科普短片）：
   *    - 0.0–3.1s  同样的豆子（片头：冒热气的咖啡杯 + 标题）
   *    - 3.1–8.9s  粉里藏着气体（滤杯内咖啡粉遇热水持续冒出二氧化碳气泡）
   *    - 8.9–15.1s 先闷蒸再注水（左右分屏：直接注水 vs 闷蒸 30 秒，附闷蒸计时条）
   *    - 15.1–18.7s 让它喘口气（咖啡杯 + 金句收尾 + 常见配比）
   * 所有动画仅由传入的秒数推导，不使用随机数，保证同一时刻画面一致。
   */
  const TOTAL_SEC = 18.7;
  const CLIP_ENDS = [3.1, 8.9, 15.1, 18.7];

  const FONT = '-apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';
  const CREAM = '#f3e3c7';
  const AMBER = '#f5be65';
  const GOOD = '#60dba9';
  const BAD = '#ff8a7a';

  const CAPTIONS = {
    zh: [
      '同样的豆子，为什么有人冲得更香？',
      '新鲜咖啡粉里藏着二氧化碳，一遇热水就往外冒。',
      '先倒一点水闷蒸三十秒，等气体排走再注水。',
      '下次冲咖啡，先给它三十秒。',
    ],
    en: [
      'Same beans. So why does one cup taste better?',
      'Fresh grounds trap CO₂ that bursts out in hot water.',
      'Bloom for 30 seconds, let the gas out, then pour.',
      'Next time, give it thirty seconds first.',
    ],
  };

  function getActiveClip(sec) {
    for (let i = 0; i < CLIP_ENDS.length; i++) {
      if (sec < CLIP_ENDS[i]) return i;
    }
    return 3;
  }

  /** 绘制带碟子的陶瓷咖啡杯与三缕缓慢摆动的热气。 */
  function drawCup(ctx, cx, cy, s, time) {
    ctx.save();
    ctx.translate(cx, cy);

    // 杯底暖色辉光
    const glow = ctx.createRadialGradient(0, 10, 6, 0, 10, 170 * s);
    glow.addColorStop(0, 'rgba(245, 190, 101, 0.2)');
    glow.addColorStop(0.6, 'rgba(180, 100, 40, 0.06)');
    glow.addColorStop(1, 'rgba(10, 6, 4, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 10, 170 * s, 0, Math.PI * 2);
    ctx.fill();

    // 碟子
    ctx.fillStyle = '#2b1d14';
    ctx.strokeStyle = 'rgba(243, 227, 199, 0.28)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.ellipse(0, 60 * s, 120 * s, 22 * s, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // 杯把
    ctx.strokeStyle = '#d8cab3';
    ctx.lineWidth = 9 * s;
    ctx.beginPath();
    ctx.arc(80 * s, 8 * s, 22 * s, -Math.PI * 0.45, Math.PI * 0.45);
    ctx.stroke();

    // 杯身
    const body = ctx.createLinearGradient(-80 * s, 0, 80 * s, 0);
    body.addColorStop(0, '#cbbca4');
    body.addColorStop(0.35, '#f2e9da');
    body.addColorStop(1, '#b9a98f');
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.moveTo(-80 * s, -28 * s);
    ctx.lineTo(80 * s, -28 * s);
    ctx.bezierCurveTo(78 * s, 28 * s, 58 * s, 56 * s, 0, 58 * s);
    ctx.bezierCurveTo(-58 * s, 56 * s, -78 * s, 28 * s, -80 * s, -28 * s);
    ctx.closePath();
    ctx.fill();

    // 杯口与咖啡液面、油脂圈
    ctx.fillStyle = '#e4d8c4';
    ctx.beginPath();
    ctx.ellipse(0, -28 * s, 80 * s, 15 * s, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#3b2414';
    ctx.beginPath();
    ctx.ellipse(0, -27 * s, 70 * s, 11.5 * s, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(214, 160, 96, 0.55)';
    ctx.lineWidth = 2 * s;
    ctx.beginPath();
    ctx.ellipse(0, -27 * s, 54 * s, 8 * s, 0, 0, Math.PI * 2);
    ctx.stroke();

    // 三缕热气：由下往上逐段变淡
    ctx.lineCap = 'round';
    ctx.lineWidth = 3.2 * s;
    for (let i = 0; i < 3; i++) {
      const x0 = (i - 1) * 26 * s;
      const steps = 22;
      for (let k = 0; k < steps; k++) {
        const y1 = -42 * s - k * 5.4 * s;
        const y2 = y1 - 5.4 * s;
        const sway = (y) => Math.sin(time * 1.5 + i * 1.9 + y * 0.045) * 9 * s;
        ctx.strokeStyle = `rgba(243, 227, 199, ${(0.42 * (1 - k / steps)).toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(x0 + sway(y1), y1);
        ctx.lineTo(x0 + sway(y2), y2);
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  /**
   * 绘制滤杯与粉层。
   * mode：'bloom' 只冒气泡；'uneven' 直接注水，水流被气体推开只走少数通道；'even' 闷蒸后均匀渗透。
   */
  function drawDripper(ctx, cx, cy, s, time, mode) {
    ctx.save();
    ctx.translate(cx, cy);

    const halfAt = (y) => 23 * s + ((40 * s - y) / (110 * s)) * 52 * s;
    const swell = mode === 'bloom' ? 6 * s + Math.sin(time * 2.2) * 1.5 * s : 0;
    const bedTop = -16 * s - swell;
    const bedBottom = 34 * s;

    // 下方分享壶口与滴落
    ctx.fillStyle = 'rgba(243, 227, 199, 0.16)';
    ctx.fillRect(-16 * s, 40 * s, 32 * s, 10 * s);
    ctx.fillStyle = '#8a5a34';
    const dropY = 54 * s + ((time * 1.3) % 1) * 34 * s;
    ctx.beginPath();
    ctx.arc(0, dropY, 3 * s, 0, Math.PI * 2);
    ctx.fill();

    // 粉层（梯形 + 顶部微微隆起）
    const bed = ctx.createLinearGradient(0, bedTop, 0, bedBottom);
    bed.addColorStop(0, '#6b4426');
    bed.addColorStop(1, '#3a2414');
    ctx.fillStyle = bed;
    ctx.beginPath();
    ctx.moveTo(-halfAt(bedTop), bedTop);
    ctx.quadraticCurveTo(0, bedTop - 10 * s - swell, halfAt(bedTop), bedTop);
    ctx.lineTo(halfAt(bedBottom), bedBottom);
    ctx.lineTo(-halfAt(bedBottom), bedBottom);
    ctx.closePath();
    ctx.fill();

    // 粉层内的水流
    ctx.lineCap = 'round';
    if (mode === 'even') {
      ctx.save();
      ctx.setLineDash([6 * s, 7 * s]);
      ctx.lineDashOffset = -time * 34 * s;
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.7)';
      ctx.lineWidth = 2 * s;
      for (let i = -3; i <= 3; i++) {
        const xTop = (i / 3.4) * halfAt(bedTop);
        const xBot = (i / 3.4) * halfAt(bedBottom);
        ctx.beginPath();
        ctx.moveTo(xTop, bedTop - 2 * s);
        ctx.lineTo(xBot, bedBottom);
        ctx.stroke();
      }
      ctx.restore();
    } else if (mode === 'uneven') {
      ctx.save();
      ctx.setLineDash([6 * s, 7 * s]);
      ctx.lineDashOffset = -time * 46 * s;
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.85)';
      ctx.lineWidth = 3 * s;
      [-0.62, 0.48].forEach((r) => {
        ctx.beginPath();
        ctx.moveTo(r * halfAt(bedTop), bedTop - 2 * s);
        ctx.lineTo(r * halfAt(bedBottom), bedBottom);
        ctx.stroke();
      });
      ctx.restore();
      // 被气体顶开的水花
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.6)';
      ctx.lineWidth = 1.6 * s;
      for (let i = 0; i < 3; i++) {
        const phase = (time * 1.4 + i * 0.33) % 1;
        const r = (6 + phase * 16) * s;
        ctx.globalAlpha = 1 - phase;
        ctx.beginPath();
        ctx.arc((i - 1) * 9 * s, bedTop - 6 * s, r, Math.PI * 1.1, Math.PI * 1.9);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    // 二氧化碳气泡（确定性伪随机分布）
    const bubbleCount = mode === 'bloom' ? 16 : mode === 'uneven' ? 9 : 0;
    for (let i = 0; i < bubbleCount; i++) {
      const phase = (time * 0.55 + i * 0.137) % 1;
      const spread = (((i * 53) % 100) / 100 - 0.5) * 1.6;
      const x = spread * halfAt(bedTop) + Math.sin(time * 2 + i) * 3 * s;
      const y = bedTop - 4 * s - phase * 78 * s;
      const r = (2.2 + (i % 3) * 1.3) * s;
      ctx.strokeStyle = `rgba(243, 227, 199, ${(0.75 * (1 - phase)).toFixed(3)})`;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 滤杯外壳
    ctx.fillStyle = 'rgba(243, 227, 199, 0.06)';
    ctx.strokeStyle = 'rgba(243, 227, 199, 0.62)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-75 * s, -70 * s);
    ctx.lineTo(75 * s, -70 * s);
    ctx.lineTo(23 * s, 40 * s);
    ctx.lineTo(-23 * s, 40 * s);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = CREAM;
    ctx.lineWidth = 4 * s;
    ctx.beginPath();
    ctx.moveTo(-84 * s, -70 * s);
    ctx.lineTo(84 * s, -70 * s);
    ctx.stroke();

    // 手冲壶注入的水柱
    if (mode !== 'bloom') {
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.8)';
      ctx.lineWidth = 3 * s;
      ctx.beginPath();
      ctx.moveTo(0, -120 * s);
      ctx.lineTo(0, bedTop - 8 * s);
      ctx.stroke();
    }

    ctx.restore();
  }

  function drawScene1Intro(ctx, w, h, sec, isPortrait, isEn) {
    if (isPortrait) {
      drawCup(ctx, w * 0.5, h * 0.36, 0.95, sec);
      ctx.textAlign = 'center';
      ctx.fillStyle = '#b9a58a';
      ctx.font = `600 13px ${FONT}`;
      ctx.fillText(isEn ? '— Everyday Science' : '— 生活小科普', w * 0.5, h * 0.58);
      ctx.fillStyle = AMBER;
      ctx.font = `800 32px ${FONT}`;
      ctx.fillText(isEn ? 'Pour-Over Coffee' : '手冲咖啡', w * 0.5, h * 0.65);
      ctx.fillStyle = '#ffffff';
      ctx.font = `700 24px ${FONT}`;
      ctx.fillText(isEn ? 'Why Bloom First?' : '为什么要先闷蒸？', w * 0.5, h * 0.72);
      return;
    }

    // 左大标题 + 右侧冒热气的咖啡杯
    const leftX = w * 0.1;
    ctx.textAlign = 'left';

    ctx.strokeStyle = AMBER;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(leftX, h * 0.31);
    ctx.lineTo(leftX + 18, h * 0.31);
    ctx.stroke();

    ctx.fillStyle = '#c9b597';
    ctx.font = `600 18px ${FONT}`;
    ctx.fillText(isEn ? 'Everyday Science' : '生活小科普', leftX + 28, h * 0.31 + 6);

    ctx.fillStyle = AMBER;
    ctx.font = `800 ${isEn ? 48 : 58}px ${FONT}`;
    ctx.fillText(isEn ? 'Pour-Over Coffee' : '手冲咖啡', leftX, h * 0.45);

    ctx.fillStyle = '#fbf6ee';
    ctx.font = `700 ${isEn ? 34 : 42}px ${FONT}`;
    ctx.fillText(isEn ? 'Why Bloom First?' : '为什么要先闷蒸？', leftX, h * 0.555);

    drawCup(ctx, w * 0.74, h * 0.52, 1.0, sec);
  }

  function drawScene2Gas(ctx, w, h, sec, isPortrait, isEn) {
    const lines = isEn
      ? ['Roasted beans keep', 'releasing carbon dioxide.', 'Fresher beans, more bubbles.']
      : ['烘焙后的咖啡豆', '会持续释放二氧化碳', '越新鲜，气泡越多'];

    if (isPortrait) {
      drawDripper(ctx, w * 0.5, h * 0.36, 0.95, sec, 'bloom');
      ctx.textAlign = 'center';
      ctx.fillStyle = AMBER;
      ctx.font = `800 44px ${FONT}`;
      ctx.fillText('CO₂', w * 0.5, h * 0.6);
      ctx.fillStyle = '#f4efe7';
      ctx.font = `600 17px ${FONT}`;
      ctx.fillText(lines[0] + (isEn ? ' ' : '，'), w * 0.5, h * 0.66);
      ctx.fillText(lines[1], w * 0.5, h * 0.7);
      ctx.fillStyle = GOOD;
      ctx.font = `600 14px ${FONT}`;
      ctx.fillText(lines[2], w * 0.5, h * 0.76);
      return;
    }

    drawDripper(ctx, w * 0.34, h * 0.54, 1.2, sec, 'bloom');

    const tx = w * 0.58;
    ctx.textAlign = 'left';
    ctx.fillStyle = AMBER;
    ctx.font = `800 64px ${FONT}`;
    ctx.fillText('CO₂', tx, h * 0.38);
    ctx.fillStyle = '#f4efe7';
    ctx.font = `600 ${isEn ? 22 : 24}px ${FONT}`;
    ctx.fillText(lines[0], tx, h * 0.5);
    ctx.fillText(lines[1], tx, h * 0.57);
    ctx.fillStyle = GOOD;
    ctx.font = `600 17px ${FONT}`;
    ctx.fillText(lines[2], tx, h * 0.67);
  }

  function drawScene3Compare(ctx, w, h, sec, isPortrait, isEn) {
    const local = Math.max(0, sec - 8.9);
    // 把本幕 6.2 秒映射为闷蒸计时的 0–30 秒
    const bloomSec = Math.min(30, Math.floor((local / 6.2) * 31));

    const recipe = isEn
      ? '15 g coffee · 30 g water · 30 s bloom'
      : '15 克粉 · 30 克水 · 闷蒸 30 秒';
    const titles = isEn ? ['Pour right away', 'Bloom 30 s first'] : ['直接注水', '先闷蒸 30 秒'];
    const verdicts = isEn
      ? ['✕ Gas pushes water aside', '✓ Water soaks in evenly']
      : ['✕ 气体把水推开，萃取不均', '✓ 气体排走，水均匀渗透'];

    const panels = isPortrait
      ? [
          { x: w * 0.5, y: h * 0.3, s: 0.62 },
          { x: w * 0.5, y: h * 0.64, s: 0.62 },
        ]
      : [
          { x: w * 0.28, y: h * 0.5, s: 1.1 },
          { x: w * 0.72, y: h * 0.5, s: 1.1 },
        ];

    ctx.textAlign = 'center';
    ctx.fillStyle = AMBER;
    ctx.font = `600 ${isPortrait ? 13 : 16}px ${MONO}`;
    ctx.fillText(recipe, w * 0.5, isPortrait ? h * 0.08 : h * 0.1);

    if (!isPortrait) {
      ctx.strokeStyle = 'rgba(243, 227, 199, 0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(w * 0.5, h * 0.18);
      ctx.lineTo(w * 0.5, h * 0.78);
      ctx.stroke();
    }

    panels.forEach((p, idx) => {
      drawDripper(ctx, p.x, p.y, p.s, sec, idx === 0 ? 'uneven' : 'even');
      ctx.textAlign = 'center';
      ctx.fillStyle = '#fbf6ee';
      ctx.font = `700 ${isPortrait ? 15 : 19}px ${FONT}`;
      ctx.fillText(titles[idx], p.x, p.y - 150 * p.s - 2);
      ctx.fillStyle = idx === 0 ? BAD : GOOD;
      ctx.font = `600 ${isPortrait ? 13 : 15}px ${FONT}`;
      ctx.fillText(verdicts[idx], p.x, p.y + 118 * p.s);
    });

    // 右侧（竖屏为下方）闷蒸计时条
    const bar = panels[1];
    const bw = isPortrait ? w * 0.56 : w * 0.3;
    const by = bar.y + 140 * bar.s;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
    ctx.beginPath();
    ctx.roundRect(bar.x - bw / 2, by, bw, 8, 4);
    ctx.fill();
    ctx.fillStyle = AMBER;
    ctx.beginPath();
    ctx.roundRect(bar.x - bw / 2, by, Math.max(6, (bw * bloomSec) / 30), 8, 4);
    ctx.fill();
    ctx.fillStyle = '#c9b597';
    ctx.font = `600 12px ${MONO}`;
    ctx.fillText(`0:${String(bloomSec).padStart(2, '0')} / 0:30`, bar.x, by + 26);
  }

  function drawScene4Outro(ctx, w, h, sec, isPortrait, isEn) {
    drawCup(ctx, w * 0.5, h * (isPortrait ? 0.38 : 0.4), isPortrait ? 0.78 : 0.8, sec);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${isPortrait ? 22 : 38}px ${FONT}`;
    ctx.fillText(
      isEn ? 'Let it breathe, then pour slowly.' : '先让它喘口气，再慢慢冲。',
      w * 0.5,
      h * (isPortrait ? 0.62 : 0.7),
    );
    ctx.fillStyle = AMBER;
    ctx.font = `500 14px ${MONO}`;
    ctx.fillText(
      isEn ? '15 g coffee · 30 g water · 30 s bloom' : '15 克粉 · 30 克水 · 闷蒸 30 秒',
      w * 0.5,
      h * (isPortrait ? 0.68 : 0.78),
    );
  }

  function createStageEngine(options) {
    const heroFx = document.getElementById('hero-fx');
    const fxCtx = heroFx.getContext('2d');
    const scCanvas = document.getElementById('scene-canvas');
    const ctx = scCanvas.getContext('2d');
    const tiles = Array.from(document.querySelectorAll('.float-tile'));

    let mx = 0.5;
    let my = 0.35;
    let smx = 0.5;
    let smy = 0.35;
    let playTime = 0.0;
    let isPlaying = true;
    let isPortrait = false;
    let lastTs = 0;

    function resizeFx() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      heroFx.width = Math.floor(heroFx.clientWidth * dpr);
      heroFx.height = Math.floor(heroFx.clientHeight * dpr);
      fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    window.addEventListener('resize', resizeFx);
    resizeFx();

    window.addEventListener('mousemove', (e) => {
      mx = e.clientX / Math.max(1, window.innerWidth);
      my = e.clientY / Math.max(1, window.innerHeight);
    });

    function drawFrame(sec) {
      const w = scCanvas.width;
      const h = scCanvas.height;
      const isEn = window.LinetestI18n.getLang() === 'en';

      // 暖棕色渐变底
      const bg = ctx.createRadialGradient(w * 0.62, h * 0.5, 24, w * 0.5, h * 0.5, w * 0.8);
      bg.addColorStop(0, '#2a1b11');
      bg.addColorStop(0.58, '#150e09');
      bg.addColorStop(1, '#0a0604');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      // 细碎暖色微尘
      ctx.fillStyle = 'rgba(245, 190, 101, 0.14)';
      for (let i = 0; i < 42; i++) {
        const sx = (((i * 197) % 1000) / 1000) * w;
        const sy = (((i * 313) % 1000) / 1000) * h;
        ctx.fillRect(sx, sy, 1.4, 1.4);
      }

      const clipIdx = getActiveClip(sec);
      if (clipIdx === 0) drawScene1Intro(ctx, w, h, sec, isPortrait, isEn);
      else if (clipIdx === 1) drawScene2Gas(ctx, w, h, sec, isPortrait, isEn);
      else if (clipIdx === 2) drawScene3Compare(ctx, w, h, sec, isPortrait, isEn);
      else drawScene4Outro(ctx, w, h, sec, isPortrait, isEn);

      // 底部影院无底框白字字幕（与截屏完全一致）
      const capText = (isEn ? CAPTIONS.en : CAPTIONS.zh)[clipIdx];
      ctx.textAlign = 'center';
      ctx.fillStyle = '#ffffff';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.9)';
      ctx.shadowBlur = 10;
      ctx.font = `700 ${isPortrait ? 14 : 21}px ${FONT}`;
      ctx.fillText(capText, w * 0.5, h - (isPortrait ? 28 : 26));
      ctx.shadowBlur = 0;

      if (options && typeof options.onFrame === 'function') {
        options.onFrame(sec, clipIdx, TOTAL_SEC);
      }
    }

    function tick(ts) {
      // Hero 聚光束与坐标网
      smx += (mx - smx) * 0.06;
      smy += (my - smy) * 0.06;
      const fw = heroFx.clientWidth;
      const fh = heroFx.clientHeight;
      fxCtx.clearRect(0, 0, fw, fh);

      fxCtx.strokeStyle = 'rgba(255, 255, 255, 0.028)';
      fxCtx.lineWidth = 1;
      for (let x = 0; x < fw; x += 48) {
        fxCtx.beginPath();
        fxCtx.moveTo(x + 0.5, 0);
        fxCtx.lineTo(x + 0.5, fh);
        fxCtx.stroke();
      }
      for (let y = 0; y < fh; y += 48) {
        fxCtx.beginPath();
        fxCtx.moveTo(0, y + 0.5);
        fxCtx.lineTo(fw, y + 0.5);
        fxCtx.stroke();
      }

      const bx = fw * (0.35 + smx * 0.3);
      const beam = fxCtx.createRadialGradient(bx, 10, 20, bx, 180, 620);
      beam.addColorStop(0, 'rgba(56, 189, 248, 0.14)');
      beam.addColorStop(0.42, 'rgba(47, 107, 255, 0.06)');
      beam.addColorStop(1, 'rgba(0, 0, 0, 0)');
      fxCtx.fillStyle = beam;
      fxCtx.fillRect(0, 0, fw, fh);

      // 6 枚磁吸视差角标
      const tSec = ts * 0.001;
      tiles.forEach((tile, idx) => {
        const p = Number(tile.dataset.parallax || 16);
        const rot = Number(tile.dataset.rot || 0);
        const tx = (smx - 0.5) * p * 2;
        const ty = (smy - 0.5) * p * 2 + Math.sin(tSec * 1.3 + idx * 1.1) * 4;
        tile.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) rotate(${rot}deg)`;
      });

      if (isPlaying) {
        const dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 0;
        playTime = (playTime + dt) % TOTAL_SEC;
      }
      lastTs = ts;
      drawFrame(playTime);
      requestAnimationFrame(tick);
    }

    requestAnimationFrame(tick);

    return {
      togglePlay() {
        isPlaying = !isPlaying;
        return isPlaying;
      },
      seekClip(idx) {
        playTime = idx === 0 ? 0.0 : CLIP_ENDS[idx - 1] + 0.2;
      },
      setPortrait(portrait) {
        isPortrait = portrait;
        scCanvas.width = portrait ? 450 : 960;
        scCanvas.height = portrait ? 800 : 540;
      },
    };
  }

  window.LinetestStage = { create: createStageEngine };
})();
