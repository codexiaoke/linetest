/* global window, document, setTimeout, clearTimeout, IntersectionObserver */
(function () {
  'use strict';

  /**
   * 页面主控制器：
   * - 串联 3D Canvas 引擎与 5 轨时间轴走带；
   * - 驱动右侧 Codex 面板 1:1 真实自动轻演（工作时长折叠行 + 分段回复 + 透明已应用条）；
   * - 管理 6 格追光、开放工程结构树逐行显现与下载交互。
   */
  function boot() {
    const i18n = window.LinetestI18n;
    i18n.init();

    const tlPlayhead = document.getElementById('tl-playhead');
    const wbTc = document.getElementById('wb-tc');
    const wbFrame = document.getElementById('wb-frame');
    const wbRes = document.getElementById('wb-res');
    const canvasFrame = document.getElementById('canvas-frame');
    const mainClips = Array.from(document.querySelectorAll('#main-lane .clip-block'));
    const appWin = document.getElementById('app-window');
    const navEl = document.querySelector('.nav');

    const stage = window.LinetestStage.create({
      onFrame(sec, clipIdx, totalSec) {
        tlPlayhead.style.left = ((sec / totalSec) * 100).toFixed(2) + '%';
        const whole = Math.floor(sec);
        const frac = Math.floor((sec - whole) * 100);
        wbTc.textContent = `00:${String(whole).padStart(2, '0')}.${String(frac).padStart(2, '0')}`;
        wbFrame.textContent = `F${Math.floor(sec * 60)}`;
        mainClips.forEach((btn, idx) => btn.classList.toggle('active', idx === clipIdx));
      },
    });

    // 滚屏平滑拉正工作台 3D 透视，并切换顶栏毛玻璃状态
    function updateScrollTilt() {
      const deg = Math.max(0, 3.8 - (window.scrollY / 320) * 3.8);
      appWin.style.transform = `rotateX(${deg.toFixed(2)}deg)`;
      if (navEl) navEl.classList.toggle('scrolled', window.scrollY > 12);
    }
    window.addEventListener('scroll', updateScrollTilt, { passive: true });
    updateScrollTilt();

    // 播放/暂停按钮
    document.getElementById('wb-play').addEventListener('click', () => {
      const playing = stage.togglePlay();
      document.getElementById('wb-ic-pause').style.display = playing ? 'block' : 'none';
      document.getElementById('wb-ic-play').style.display = playing ? 'none' : 'block';
    });

    // 点击 4 个主画或旁白片段跳帧
    document.querySelectorAll('[data-clip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        stage.seekClip(Number(btn.getAttribute('data-clip')));
      });
    });

    // 16:9 ↔ 9:16 实时重排画布
    document.querySelectorAll('[data-aspect]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const isPortrait = btn.getAttribute('data-aspect') === '9:16';
        canvasFrame.classList.toggle('portrait', isPortrait);
        stage.setPortrait(isPortrait);
        wbRes.textContent = isPortrait ? '1080×1920' : '1920×1080';
        document
          .querySelectorAll('[data-aspect]')
          .forEach((b) => b.classList.toggle('active', b === btn));
      });
    });

    /* ======================================================================
       右侧 Codex 面板 1:1 真实自动轻演
       ====================================================================== */
    const workedBtn = document.getElementById('worked-row');
    const workedDot = document.getElementById('worked-dot');
    const workedLabel = document.getElementById('worked-label');
    const workedTrace = document.getElementById('worked-trace');
    const proseParagraphs = Array.from(document.querySelectorAll('#agent-prose p'));
    const settledWrap = document.getElementById('settled-inline-wrap');
    const settledBtn = document.getElementById('settled-inline-btn');
    const settledList = document.getElementById('settled-inline-list');
    let demoTimers = [];

    function clearTimers() {
      demoTimers.forEach((id) => clearTimeout(id));
      demoTimers = [];
    }

    function showCompletedDirectorState() {
      clearTimers();
      workedDot.style.display = 'none';
      workedLabel.textContent = i18n.t('wb.workedDone');
      proseParagraphs.forEach((p) => p.classList.remove('hidden-step'));
      settledWrap.classList.remove('hidden-step');
    }

    function runDirectorDemo() {
      clearTimers();
      workedDot.style.display = 'inline-block';
      workedLabel.textContent = i18n.t('wb.workingNow');
      workedTrace.classList.remove('open');
      settledList.classList.remove('open');
      settledWrap.classList.add('hidden-step');
      proseParagraphs.forEach((p) => p.classList.add('hidden-step'));

      demoTimers.push(
        setTimeout(() => {
          workedDot.style.display = 'none';
          workedLabel.textContent = i18n.t('wb.workedDone');
          proseParagraphs.forEach((p, idx) => {
            demoTimers.push(setTimeout(() => p.classList.remove('hidden-step'), idx * 220));
          });
          demoTimers.push(setTimeout(() => settledWrap.classList.remove('hidden-step'), 920));
        }, 780),
      );
    }

    workedBtn.addEventListener('click', () => {
      const open = workedTrace.classList.toggle('open');
      document.getElementById('worked-chev').textContent = open ? '⌄' : '›';
    });

    settledBtn.addEventListener('click', () => {
      const open = settledList.classList.toggle('open');
      document.getElementById('settled-chev').textContent = open ? '⌄' : '›';
    });

    document.getElementById('replay-demo').addEventListener('click', runDirectorDemo);
    showCompletedDirectorState();

    i18n.onChange(() => {
      if (workedDot.style.display === 'none') {
        workedLabel.textContent = i18n.t('wb.workedDone');
      } else {
        workedLabel.textContent = i18n.t('wb.workingNow');
      }
    });

    /* ======================================================================
       6 格生态横条追光 + 开放工程目录树逐行重播
       ====================================================================== */
    document.querySelectorAll('#spotlight-strip .strip-cell').forEach((cell) => {
      cell.addEventListener('mousemove', (e) => {
        const r = cell.getBoundingClientRect();
        cell.style.setProperty('--sx', e.clientX - r.left + 'px');
        cell.style.setProperty('--sy', e.clientY - r.top + 'px');
      });
    });

    // 开放工程结构树逐行显现
    const termLines = Array.from(document.querySelectorAll('#term-box .term-line'));
    function playTerminal() {
      termLines.forEach((l) => l.classList.add('pending'));
      termLines.forEach((l, i) => {
        setTimeout(() => l.classList.remove('pending'), 80 + i * 170);
      });
    }
    document.getElementById('replay-term').addEventListener('click', playTerminal);

    // 滚屏微升动效（默认可见，绝不隐藏首屏内容）
    const reveals = Array.from(document.querySelectorAll('.reveal'));
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) {
              entry.target.classList.remove('entering');
              entry.target.classList.add('in');
              if (entry.target.id === 'open') playTerminal();
              io.unobserve(entry.target);
            }
          });
        },
        { threshold: 0.12 },
      );
      reveals.forEach((el) => {
        if (el.getBoundingClientRect().top > window.innerHeight * 0.95) {
          el.classList.add('entering');
        }
        io.observe(el);
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
