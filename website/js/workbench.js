/* global window, document, navigator, fetch, AbortController, URLSearchParams, setTimeout, clearTimeout, IntersectionObserver */
(function () {
  'use strict';

  const REPO_SLUG = 'codexiaoke/linetest';
  const DOWNLOAD_PREFIX = `https://github.com/${REPO_SLUG}/releases/download/`;
  const RELEASE_TAG_PREFIX = `https://github.com/${REPO_SLUG}/releases/tag/`;
  const DEFAULT_VERSION = '0.9.0';

  /** 最新桌面端发行版下载配置（静态回退与 codexiaoke/linetest Releases 保持同步，在线时自动拉取最新版本）。 */
  const releaseState = {
    version: DEFAULT_VERSION,
    tag: `v${DEFAULT_VERSION}`,
    releaseUrl: `${RELEASE_TAG_PREFIX}v${DEFAULT_VERSION}`,
    zipUrl: `${DOWNLOAD_PREFIX}v${DEFAULT_VERSION}/Linetest-${DEFAULT_VERSION}-win-x64.zip`,
    shaUrl: `${DOWNLOAD_PREFIX}v${DEFAULT_VERSION}/SHA256SUMS.txt`,
    mac: {
      url: `${DOWNLOAD_PREFIX}v${DEFAULT_VERSION}/Linetest-${DEFAULT_VERSION}-arm64.dmg`,
      filename: `Linetest-${DEFAULT_VERSION}-arm64.dmg`,
      heroKey: 'hero.btn.mac',
      altKey: 'hero.alt.mac',
      ctaKey: 'cta.mac',
      ctaAltKey: 'cta.alt.mac',
      noteKey: 'cta.note.mac',
      icon: '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45z" /></svg>',
    },
    win: {
      url: `${DOWNLOAD_PREFIX}v${DEFAULT_VERSION}/Linetest-${DEFAULT_VERSION}-win-x64.exe`,
      filename: `Linetest-${DEFAULT_VERSION}-win-x64.exe`,
      heroKey: 'hero.btn.win',
      altKey: 'hero.alt.win',
      ctaKey: 'cta.win',
      ctaAltKey: 'cta.alt.win',
      noteKey: 'cta.note.win',
      icon: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M3 3h8.4v8.4H3V3zm9.6 0H21v8.4h-8.4V3zM3 12.6h8.4V21H3v-8.4zm9.6 0H21V21h-8.4v-8.4z" /></svg>',
    },
  };

  function formatStars(count) {
    if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) return '';
    if (count >= 1000) return `${(count / 1000).toFixed(count >= 10000 ? 0 : 1)}k`;
    return String(count);
  }

  async function fetchJsonWithTimeout(url, ms) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    try {
      const res = await fetch(url, {
        signal: ctrl.signal,
        headers: { Accept: 'application/vnd.github+json' },
      });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 识别访客操作系统，决定主下载按钮指向 Windows 或 macOS。
   * 支持 `?os=win` / `?os=mac` 覆盖以便验收测试。
   */
  function detectPlatform() {
    try {
      const override = (new URLSearchParams(window.location.search).get('os') || '').toLowerCase();
      if (override === 'win' || override === 'windows') return 'win';
      if (override === 'mac' || override === 'macos') return 'mac';
    } catch {
      // 忽略异常 URL 查询参数
    }

    const uaDataPlatform =
      navigator.userAgentData && typeof navigator.userAgentData.platform === 'string'
        ? navigator.userAgentData.platform
        : '';
    const platformHint = `${uaDataPlatform} ${navigator.platform || ''} ${navigator.userAgent || ''}`;
    if (/windows|win32|win64|wow64/i.test(platformHint)) return 'win';
    return 'mac';
  }

  /**
   * 页面主控制器：
   * - 按访客操作系统自动切换 Windows / macOS 下载链接、图标与说明；
   * - 串联 3D Canvas 引擎与 5 轨时间轴走带；
   * - 驱动右侧 Codex 面板 1:1 真实自动轻演（工作时长折叠行 + 分段回复 + 透明已应用条）；
   * - 管理 6 格追光、开放工程结构树逐行显现与下载交互。
   */
  function boot() {
    const i18n = window.LinetestI18n;
    i18n.init();

    const detectedOs = detectPlatform();

    function applyVersionText(text) {
      return text
        .replaceAll(`v${DEFAULT_VERSION}`, releaseState.tag)
        .replaceAll(DEFAULT_VERSION, releaseState.version);
    }

    function syncDownloadTargets() {
      const primaryRel = releaseState[detectedOs];
      const altRel = releaseState[detectedOs === 'win' ? 'mac' : 'win'];
      const heroBtn = document.getElementById('hero-dl-btn');
      const heroLabel = document.getElementById('hero-dl-label');
      const heroVerLink = document.getElementById('hero-ver-link');
      const heroAlt = document.getElementById('hero-alt-dl');
      const openBtn = document.getElementById('open-dl-btn');
      const dlBtn = document.getElementById('dl-btn');
      const dlLabel = document.getElementById('dl-btn-label');
      const dlAltBtn = document.getElementById('dl-alt-btn');
      const dlAltLabel = document.getElementById('dl-alt-label');
      const dlNote = document.getElementById('dl-note');
      const dlZip = document.getElementById('dl-zip-link');
      const dlSha = document.getElementById('dl-sha-link');

      if (heroBtn) heroBtn.href = primaryRel.url;
      if (heroLabel) {
        heroLabel.setAttribute('data-i18n', primaryRel.heroKey);
        heroLabel.textContent = i18n.t(primaryRel.heroKey);
      }
      if (heroVerLink) {
        heroVerLink.href = releaseState.releaseUrl;
        heroVerLink.textContent = releaseState.tag;
      }
      if (heroAlt) {
        heroAlt.href = altRel.url;
        heroAlt.setAttribute('data-i18n', altRel.altKey);
        heroAlt.textContent = i18n.t(altRel.altKey);
      }
      if (openBtn) openBtn.href = primaryRel.url;
      if (dlBtn) dlBtn.href = primaryRel.url;
      if (dlLabel) {
        dlLabel.setAttribute('data-i18n', primaryRel.ctaKey);
        dlLabel.textContent = applyVersionText(i18n.t(primaryRel.ctaKey));
      }
      if (dlAltBtn) dlAltBtn.href = altRel.url;
      if (dlAltLabel) {
        dlAltLabel.setAttribute('data-i18n', altRel.ctaAltKey);
        dlAltLabel.textContent = i18n.t(altRel.ctaAltKey);
      }
      if (dlNote) {
        dlNote.setAttribute('data-i18n', primaryRel.noteKey);
        dlNote.textContent = applyVersionText(i18n.t(primaryRel.noteKey));
      }
      if (dlZip) dlZip.href = releaseState.zipUrl;
      if (dlSha) dlSha.href = releaseState.shaUrl;
      document.querySelectorAll('[data-dl-icon="primary"]').forEach((el) => {
        el.innerHTML = primaryRel.icon;
      });
      document.querySelectorAll('[data-dl-icon="alt"]').forEach((el) => {
        el.innerHTML = altRel.icon;
      });
    }
    syncDownloadTargets();

    // 在公网 http(s) 访问时静默刷新 GitHub 最新发行版链接与 Star 数，失败保留静态回退。
    if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
      fetchJsonWithTimeout(`https://api.github.com/repos/${REPO_SLUG}/releases/latest`, 3000).then(
        (rel) => {
          if (!rel || typeof rel.tag_name !== 'string' || !/^v\d+\.\d+\.\d+/.test(rel.tag_name)) {
            return;
          }
          const assets = Array.isArray(rel.assets) ? rel.assets : [];
          const findAsset = (suffix) =>
            assets.find(
              (a) =>
                a &&
                typeof a.name === 'string' &&
                a.name.endsWith(suffix) &&
                typeof a.browser_download_url === 'string' &&
                a.browser_download_url.startsWith(DOWNLOAD_PREFIX),
            );
          const macAsset = findAsset('-arm64.dmg');
          const winAsset = findAsset('-win-x64.exe');
          const zipAsset = findAsset('-win-x64.zip');
          const shaAsset = findAsset('SHA256SUMS.txt');
          if (!macAsset && !winAsset) return;

          releaseState.tag = rel.tag_name;
          releaseState.version = rel.tag_name.slice(1);
          if (typeof rel.html_url === 'string' && rel.html_url.startsWith(RELEASE_TAG_PREFIX)) {
            releaseState.releaseUrl = rel.html_url;
          }
          if (macAsset) {
            releaseState.mac.url = macAsset.browser_download_url;
            releaseState.mac.filename = macAsset.name;
          }
          if (winAsset) {
            releaseState.win.url = winAsset.browser_download_url;
            releaseState.win.filename = winAsset.name;
          }
          if (zipAsset) releaseState.zipUrl = zipAsset.browser_download_url;
          if (shaAsset) releaseState.shaUrl = shaAsset.browser_download_url;
          syncDownloadTargets();
        },
      );

      fetchJsonWithTimeout(`https://api.github.com/repos/${REPO_SLUG}`, 3000).then((repo) => {
        const formatted = repo ? formatStars(repo.stargazers_count) : '';
        const starEl = document.getElementById('nav-gh-stars');
        if (starEl && formatted) {
          starEl.textContent = formatted;
          starEl.hidden = false;
        }
      });
    }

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
      syncDownloadTargets();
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
