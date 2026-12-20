/* global window, document, navigator, fetch, AbortController, setTimeout, clearTimeout, URLSearchParams */
(function () {
  'use strict';

  /** 中英双语词典，完整覆盖整站及高保真工作台内的菜单、轨道、字幕与 Codex 回复。 */
  const DICT = {
    zh: {
      'meta.title': 'Linetest | 会说话，就会做视频',
      'nav.templates': '模板',
      'templates.title': '22 套模板，<span>换个题目就能用</span>',
      'templates.desc':
        '每一套都是 Linetest 现场渲染的动画，选中后告诉导演你的题目，画面、旁白和配乐跟着换。',
      'templates.all': '全部',
      'templates.close': '关闭样片',
      'templates.download': '下载 Linetest 试试',
      'nav.stack': '能力',
      'nav.download': '下载',
      'hero.title': '会说话，<br />就会做视频。',
      'hero.desc':
        '告诉它你想讲什么，画面、旁白、字幕和配乐一起做好。想改哪里就说哪里，每一处修改都由你点头才生效。',
      'hero.btn.mac': '下载 macOS 版',
      'hero.btn.win': '下载 Windows 版',
      'hero.btn.github': 'GitHub 开源',
      'hero.alt.mac': '下载 macOS 版',
      'hero.alt.win': '下载 Windows 版',
      'hero.meta': 'MIT 开源免费 · 不卖积分',
      'wb.workTitle': '手冲咖啡为什么要先闷蒸',
      'wb.style': '成片风格 ⌄',
      'wb.export': '导出 MP4 ↗',
      'wb.r1': '素材',
      'wb.r2': '元素',
      'wb.r3': '音频',
      'wb.r4': '字幕',
      'wb.r5': '特效',
      'wb.r6': '转场',
      'wb.r7': '批注',
      'wb.online': '> 在线素材与生成',
      'wb.cat1': '数据与对比',
      'wb.cat2': '贴纸与叙事',
      'wb.cat3': '媒体与引用',
      'wb.cat4': '代码与原理',
      'wb.e1': '数据图表',
      'wb.e2': '对比表',
      'wb.e3': '数据 HUD',
      'wb.e4': '贴纸角色',
      'wb.e5': '故事看板',
      'wb.e6': '引用卡片',
      'wb.e7': '画中画框',
      'wb.e8': '说明卡',
      'wb.e9': '字幕',
      'wb.askBox': '框选提问',
      'wb.layoutCheck': '排版检查',
      'wb.tracks': '轨道',
      'wb.snap': '吸附',
      'wb.zoom': '缩放',
      'wb.tOverlay': '叠加',
      'wb.tMain': '主画',
      'wb.tHint': '提示',
      'wb.tVoice': '旁白',
      'wb.tAudio1': '音频 1',
      'wb.c1': '同样的豆子',
      'wb.c2': '粉里藏着气体',
      'wb.c3': '先闷蒸再注水',
      'wb.c4': '让它喘口气',
      'wb.bgm': '极简专注',
      'wb.take4': '4版',
      'wb.take3': '3版',
      'wb.take2': '2版',
      'wb.connected': '已连接',
      'wb.userPrompt':
        '帮我做一条 15 到 20 秒的生活小科普，讲清楚手冲咖啡为什么要先闷蒸。开头做个温暖一点的动态片头，后面配上图解和前后对比，再配好中文旁白和轻柔的背景音乐。',
      'wb.workingNow': '正在工作 · 导演成片中...',
      'wb.workedDone': '工作了 25 分 29 秒',
      'wb.p1':
        '<strong>18.7 秒的手冲咖啡小科普已完成</strong>，可以在 Linetest 里直接播放《手冲咖啡为什么要先闷蒸》。普通话旁白、中文字幕和轻柔底乐都已就位，旁白响起时音乐会自动压低。',
      'wb.p2':
        '片头是一杯冒着热气的咖啡；随后把咖啡粉里的二氧化碳画成不断上浮的气泡，一眼就能看出“粉在排气”。',
      'wb.p3':
        '对比镜头左右分屏：直接注水时，水被气体推开，只从几条通道流走；先闷蒸再冲，水会均匀渗过整层粉。画面上标出了常见配比：<strong>15 克粉配 30 克水，闷蒸约 30 秒</strong>。片尾收在一句话上：“先让它喘口气，再慢慢冲。”',
      'wb.p4': '四幕均已抽帧检查，横屏预检通过。声音已核对轨道和混音设置，尚未整片试听。',
      'wb.settledInline': '已应用 11 项修改 共 57 处变更',
      'wb.replay': '↻ 重播导演成片过程',
      'wb.placeholder': '描述想做的视频，或框选画面提问...',
      'wb.perm': '逐项审批 ⌄',
      'stack.title': '不卖积分，用你已有的 AI。',
      'stack.desc':
        'Linetest 不转卖 AI 额度，而是直接连上你电脑里已经登录的 AI 助手。录屏、配音、渲染和导出都在本机完成，作品只保存在你自己的电脑里。',
      'stack.n1': 'Codex',
      'stack.s1': '用你自己的订阅',
      'stack.n2': 'Claude Code',
      'stack.s2': '用你自己的订阅',
      'stack.n3': 'Gemini 等',
      'stack.s3': 'Pi · OpenCode 也可以',
      'stack.n4': '一键录屏',
      'stack.s4': '录下屏幕与应用画面',
      'stack.n5': '11 种配音',
      'stack.s5': '云端音色或本机朗读',
      'stack.n6': '本机导出',
      'stack.s6': '直接生成 MP4',
      'stack.c1': 'MIT 开源免费，不卖积分不设额度',
      'stack.c2': '渲染与导出全在本机完成',
      'stack.c3': '预览看到什么，导出就是什么',
      'stack.c4': '基于开放 ACP / MCP 协议与导演技能扩展',
      'open.title': '拍一次，改到满意为止。',
      'open.replayTerm': '↻ 重播',
      'open.f1': '# 时间轴与每一次修改',
      'open.f2': '# 画面与动画',
      'open.f3': '# 录屏、旁白和音乐',
      'open.f4': '# 预览缓存',
      'open.f5': '# 课程索引',
      'open.p1':
        '<strong>改哪里，就说哪里。</strong>AI 的每处修改都是一张卡片，可以先试看，再单独接受或拒绝。标为定稿的部分，AI 想改也会被拦下。',
      'open.p2':
        '<strong>画面跟着话走。</strong>画面对准每一句台词，说话时音乐自动让路；剪掉一段停顿，后面的画面自动跟上。',
      'open.p3':
        '<strong>横屏竖屏，一次做完。</strong>每段画面和旁白都能保留好几个版本随时切换，一键重排成 9:16 竖屏。',
      'open.p4':
        '<strong>作品就是一个普通文件夹。</strong>想备份、想搬走都行，不会被锁在某个软件或某个云端里。',
      'open.cta': '下载桌面端',
      'open.github': '在 GitHub 查看源码 ↗',
      'open.back': '回到上方看演示 ↗',
      'cta.title': '有想讲的事，<br />就把它做成视频。',
      'cta.desc': 'MIT 开源免费，不卖积分，所有处理都在本机完成。打开它，说出你想讲的第一句话。',
      'cta.mac': '下载 macOS 版（v0.8.0）',
      'cta.win': '下载 Windows 版（v0.8.0）',
      'cta.alt.mac': '下载 macOS 版',
      'cta.alt.win': '下载 Windows 版',
      'cta.req': '查看全部发行版 ↗',
      'cta.note.mac':
        '支持 macOS 13+（Apple Silicon）与 Windows 10/11（x64）· 当前推荐：Linetest-0.8.0-arm64.dmg',
      'cta.note.win':
        '支持 Windows 10/11（x64）与 macOS 13+（Apple Silicon）· 当前推荐：Linetest-0.8.0-win-x64.exe（另提供免安装 ZIP）',
      'cta.zip': 'Windows 免安装 ZIP',
      'cta.sha': 'SHA256 校验',
      'cta.source': 'GitHub 源码（MIT）↗',
      'footer.sub': '会说话，就会做视频',
      'footer.author':
        '由 <a class="footer-author" href="https://codexiaoke.com/" target="_blank" rel="noopener noreferrer">小柯 ↗</a> 创作',
      'footer.open': '怎么改片',
      'footer.releases': '发行版',
      'footer.issues': '反馈',
    },
    en: {
      'meta.title': 'Linetest | If you can talk, you can make videos',
      'nav.templates': 'Templates',
      'templates.title': '22 templates. <span>Just add your topic.</span>',
      'templates.desc':
        'Linetest renders each animation in real time. Pick a template and give the director a topic to tailor the visuals, voiceover, and music.',
      'templates.all': 'All',
      'templates.close': 'Close preview',
      'templates.download': 'Download Linetest to try it',
      'nav.stack': 'Features',
      'nav.download': 'Download',
      'hero.title': 'If you can talk,<br />you can make videos.',
      'hero.desc':
        'Say what you want to explain. Visuals, voiceover, captions, and music come together for you. Want something changed? Just say so—nothing takes effect until you approve it.',
      'hero.btn.mac': 'Download for macOS',
      'hero.btn.win': 'Download for Windows',
      'hero.btn.github': 'Star on GitHub',
      'hero.alt.mac': 'Download for macOS',
      'hero.alt.win': 'Download for Windows',
      'hero.meta': 'Free & MIT Open Source · No AI credits',
      'wb.workTitle': 'Why Pour-Over Coffee Blooms',
      'wb.style': 'Theme ⌄',
      'wb.export': 'Export MP4 ↗',
      'wb.r1': 'Media',
      'wb.r2': 'Elements',
      'wb.r3': 'Audio',
      'wb.r4': 'Captions',
      'wb.r5': 'Effects',
      'wb.r6': 'Trans.',
      'wb.r7': 'Notes',
      'wb.online': '> Online Media & Gen',
      'wb.cat1': 'Data & Compare',
      'wb.cat2': 'Stickers & Story',
      'wb.cat3': 'Media & Quote',
      'wb.cat4': 'Code & Diagrams',
      'wb.e1': 'Charts',
      'wb.e2': 'Compare',
      'wb.e3': 'Data HUD',
      'wb.e4': 'Character',
      'wb.e5': 'Storyboard',
      'wb.e6': 'Quote',
      'wb.e7': 'PiP Frame',
      'wb.e8': 'Callout',
      'wb.e9': 'Subtitles',
      'wb.askBox': 'Box Ask',
      'wb.layoutCheck': 'Layout Check',
      'wb.tracks': 'Tracks',
      'wb.snap': 'Snap',
      'wb.zoom': 'Zoom',
      'wb.tOverlay': 'Overlay',
      'wb.tMain': 'Main',
      'wb.tHint': 'Hints',
      'wb.tVoice': 'Voice',
      'wb.tAudio1': 'Audio 1',
      'wb.c1': 'Same beans',
      'wb.c2': 'Trapped gas',
      'wb.c3': 'Bloom, then pour',
      'wb.c4': 'Let it breathe',
      'wb.bgm': 'Minimal Focus',
      'wb.take4': '4v',
      'wb.take3': '3v',
      'wb.take2': '2v',
      'wb.connected': 'Connected',
      'wb.userPrompt':
        'Make a 15–20s everyday-science short explaining why pour-over coffee needs a bloom. Open with a warm animated intro, then diagrams and a before/after comparison, plus voiceover and soft background music.',
      'wb.workingNow': 'Working · Directing scenes...',
      'wb.workedDone': 'Worked 25m 29s',
      'wb.p1':
        '<strong>Your 18.7s coffee explainer is ready</strong> to play right inside Linetest. Voiceover, captions, and soft background music are in place, and the music ducks automatically whenever the narrator speaks.',
      'wb.p2':
        'The intro opens on a steaming cup, then draws the CO₂ trapped in the grounds as rising bubbles—so anyone can see the coffee “breathing out.”',
      'wb.p3':
        'The comparison is a split screen: poured straight away, the gas pushes water into a few channels; after a bloom, water soaks evenly through the whole bed. On screen is a common ratio: <strong>15 g coffee, 30 g water, about 30 s</strong>. Closing line: “Let it breathe, then pour slowly.”',
      'wb.p4':
        'All 4 scenes frame-checked; landscape layout passed. Track levels and mix settings verified; full playback not yet reviewed.',
      'wb.settledInline': 'Applied 11 edits · 57 changes',
      'wb.replay': '↻ Replay directing pass',
      'wb.placeholder': 'Describe the video, or box-select a frame to ask...',
      'wb.perm': 'Approve each ⌄',
      'stack.title': 'No credits. Use the AI you already have.',
      'stack.desc':
        'Linetest never resells AI credits—it connects to the AI assistant already signed in on your computer. Recording, voiceover, rendering, and export all run locally on your computer, and your projects stay on your own disk.',
      'stack.n1': 'Codex',
      'stack.s1': 'Your subscription',
      'stack.n2': 'Claude Code',
      'stack.s2': 'Your subscription',
      'stack.n3': 'Gemini & more',
      'stack.s3': 'Pi · OpenCode too',
      'stack.n4': 'Screen recording',
      'stack.s4': 'Capture screen & apps',
      'stack.n5': '11 voice services',
      'stack.s5': 'Cloud or on-device',
      'stack.n6': 'Local export',
      'stack.s6': 'Straight to MP4',
      'stack.c1': 'Free & MIT open source',
      'stack.c2': 'Local rendering and export',
      'stack.c3': 'What you preview is what you export',
      'stack.c4': 'Open ACP / MCP & director skills',
      'open.title': 'Record once. Revise until it’s right.',
      'open.replayTerm': '↻ Replay',
      'open.f1': '# timeline & every edit',
      'open.f2': '# visuals & animation',
      'open.f3': '# recordings, voice & music',
      'open.f4': '# preview cache',
      'open.f5': '# course index',
      'open.p1':
        '<strong>Point at it, say what to change.</strong> Every AI edit arrives as a card you can preview, then accept or reject on its own. Anything you mark final is off-limits to the AI.',
      'open.p2':
        '<strong>Visuals follow your words.</strong> Visuals line up with each spoken line, music steps aside when you talk, and cutting a pause pulls everything after it into place.',
      'open.p3':
        '<strong>Landscape and vertical in one go.</strong> Keep several versions of every shot and line to switch between, and reflow to 9:16 in one click.',
      'open.p4':
        '<strong>A project is just a folder.</strong> Back it up or move it anywhere—never locked into one app or one cloud.',
      'open.cta': 'Download desktop app',
      'open.github': 'GitHub source ↗',
      'open.back': 'Back to the demo ↗',
      'cta.title': 'Got something to explain?<br />Make it a video.',
      'cta.desc':
        'Free and open source under MIT, with no AI credits—everything runs locally on your computer. Open it and say the first thing you want to explain.',
      'cta.mac': 'Download for macOS (v0.8.0)',
      'cta.win': 'Download for Windows (v0.8.0)',
      'cta.alt.mac': 'Download for macOS',
      'cta.alt.win': 'Download for Windows',
      'cta.req': 'All Releases ↗',
      'cta.note.mac':
        'Supports macOS 13+ (Apple Silicon) & Windows 10/11 (x64) · Recommended: Linetest-0.8.0-arm64.dmg',
      'cta.note.win':
        'Supports Windows 10/11 (x64) & macOS 13+ (Apple Silicon) · Recommended: Linetest-0.8.0-win-x64.exe (portable ZIP also available)',
      'cta.zip': 'Windows Portable ZIP',
      'cta.sha': 'SHA256SUMS',
      'cta.source': 'Source on GitHub (MIT) ↗',
      'footer.sub': 'If you can talk, you can make videos',
      'footer.author':
        'Made by <a class="footer-author" href="https://codexiaoke.com/" target="_blank" rel="noopener noreferrer">xiaoke ↗</a>',
      'footer.open': 'Editing',
      'footer.releases': 'Releases',
      'footer.issues': 'Issues',
    },
  };

  const ZH_COUNTRIES = new Set(['CN', 'HK', 'TW', 'MO', 'SG']);
  let currentLang = 'zh';
  const listeners = [];

  function t(key) {
    return (DICT[currentLang] && DICT[currentLang][key]) || DICT.zh[key] || key;
  }

  function applyLanguage(lang, geoInfo) {
    currentLang = lang === 'en' ? 'en' : 'zh';
    document.documentElement.lang = currentLang === 'zh' ? 'zh-CN' : 'en';
    document.documentElement.dataset.lang = currentLang;
    document.title = t('meta.title');

    const curEl = document.getElementById('lang-current');
    if (curEl) curEl.textContent = currentLang === 'zh' ? '中文' : 'English';

    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const k = el.getAttribute('data-i18n');
      if (k) el.textContent = t(k);
    });
    document.querySelectorAll('[data-i18n-html]').forEach((el) => {
      const k = el.getAttribute('data-i18n-html');
      if (k) el.innerHTML = t(k);
    });
    document.querySelectorAll('[data-pick-lang]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-pick-lang') === currentLang);
    });
    if (geoInfo) {
      const geoEl = document.getElementById('geo-status');
      if (geoEl) geoEl.textContent = geoInfo;
    }

    listeners.forEach((fn) => fn(currentLang));
  }

  async function detectCountryByIP() {
    if (typeof window.__LINETEST_GEO_COUNTRY__ === 'string' && window.__LINETEST_GEO_COUNTRY__) {
      return window.__LINETEST_GEO_COUNTRY__.toUpperCase();
    }
    const proto = window.location.protocol;
    const host = window.location.hostname;
    const isPublic =
      (proto === 'http:' || proto === 'https:') &&
      host !== '' &&
      host !== 'localhost' &&
      host !== '127.0.0.1' &&
      !host.endsWith('.local');
    if (!isPublic) return null;

    const getText = async (url, ms) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), ms);
      try {
        const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
        return res.ok ? await res.text() : null;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    };

    const trace = await getText('https://www.cloudflare.com/cdn-cgi/trace', 2200);
    if (trace) {
      const match = trace.match(/^loc=([A-Z]{2})$/m);
      if (match && match[1]) return match[1];
    }

    const backup = await getText('https://ipwho.is/', 2200);
    if (backup) {
      try {
        const json = JSON.parse(backup);
        if (json && typeof json.country_code === 'string' && json.country_code.length === 2) {
          return json.country_code.toUpperCase();
        }
      } catch {
        return null;
      }
    }
    return null;
  }

  function initI18n() {
    const menu = document.getElementById('lang-menu');
    const trigger = document.getElementById('lang-trigger');
    if (menu && trigger) {
      trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        const open = menu.classList.toggle('open');
        trigger.setAttribute('aria-expanded', String(open));
      });
      document.addEventListener('click', () => {
        menu.classList.remove('open');
        trigger.setAttribute('aria-expanded', 'false');
      });
    }

    let manual = false;
    document.querySelectorAll('[data-pick-lang]').forEach((btn) => {
      btn.addEventListener('click', () => {
        manual = true;
        const next = btn.getAttribute('data-pick-lang');
        try {
          window.localStorage.setItem('linetest_lang', next);
        } catch {
          // 隐身模式可能禁止 localStorage
        }
        applyLanguage(next, 'Manual');
        if (menu) menu.classList.remove('open');
      });
    });

    const queryLang = new URLSearchParams(window.location.search).get('lang');
    if (queryLang === 'zh' || queryLang === 'en') {
      applyLanguage(queryLang, 'Query: ?lang=' + queryLang);
      return;
    }

    let saved;
    try {
      saved = window.localStorage.getItem('linetest_lang');
    } catch {
      saved = null;
    }
    if (saved === 'zh' || saved === 'en') {
      applyLanguage(saved, 'Saved');
      return;
    }

    const navZh = (navigator.language || 'zh').toLowerCase().startsWith('zh');
    applyLanguage(navZh ? 'zh' : 'en', 'Geo-IP: Auto');

    detectCountryByIP().then((code) => {
      if (manual || !code) return;
      applyLanguage(ZH_COUNTRIES.has(code) ? 'zh' : 'en', 'Geo-IP: ' + code);
    });
  }

  window.LinetestI18n = {
    t,
    getLang: () => currentLang,
    onChange: (fn) => listeners.push(fn),
    init: initI18n,
  };
})();
