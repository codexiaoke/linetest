import assert from 'node:assert/strict';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fixture } from '../../../renderer/shared/testing/fixture.js';
import { app, BrowserWindow, ipcMain, nativeImage } from 'electron';
import { FILM_FONTS, FILM_FONT_STACKS } from '@linetest/contracts';
import { withRasterizer } from '../../domains/export/index.js';

app.setPath('userData', process.cwd());
app.on('window-all-closed', () => {});

// 在发出快照前开始观测，防止轮询漏掉第一张可见的回退字帧。
const observe = `(() => {
  window.samples = [];
  new MutationObserver(() => {
    const slot = document.querySelector('iframe[data-scene-canvas]');
    if (!slot || !slot.contentDocument?.querySelector('svg')) return;
    const doc = slot.contentDocument;
    const text = doc.querySelector('text');
    const width = text.getComputedTextLength();
    const clone = text.cloneNode(true);
    clone.style.fontFamily = 'sans-serif';
    text.after(clone);
    const fallback = clone.getComputedTextLength();
    clone.remove();
    samples.push({
      sandbox: slot.sandbox.value,
      loaded: [...doc.fonts].some(f => f.family === 'smiley-sans' && f.status === 'loaded'),
      isolated: ![...document.fonts].some(f => f.family === 'smiley-sans'),
      distinct: width > 0 && Math.abs(width - fallback) > 0.1,
      csp: doc.querySelector('meta[http-equiv]')?.content.includes("default-src 'none'"),
      frame: doc.body.textContent,
    });
  }).observe(document.body, {subtree:true, attributes:true, attributeFilter:['data-scene-canvas'], childList:true});
})()`;

/** 合成 1080p 代码画面和字幕，经过工作台真实走带与双缓冲。 */
function previewSnapshot(runtime: 'html' | 'canvas2d') {
  const base = fixture('base');
  assert(base.view.status === 'base');
  const { work, timeline } = base.view;
  const first = work.tracks[0]?.clips[0];
  assert(first);
  const clip = {
    ...first,
    takes: [
      {
        id: first.activeTakeId,
        label: '代码',
        payload: { kind: 'custom_scene', runtime, path: 'scenes/test.ts', props: {} },
      },
    ],
  };
  const voice = {
    ...first,
    id: 'voiceclip',
    activeTakeId: 'voice-a',
    takes: [
      {
        id: 'voice-a',
        label: '字幕',
        payload: { kind: 'narration', text: '字幕春山 01234', words: [] },
      },
    ],
  };
  const tracks = work.tracks.map((t) => ({
    ...t,
    clips: t.kind === 'main' ? [clip] : t.kind === 'voice' ? [voice] : [],
  }));
  const clips = [...timeline.clips, { ...timeline.clips[0], clipId: voice.id, trackId: 'voice' }];
  return {
    ...base,
    view: {
      ...base.view,
      timeline: { ...timeline, clips },
      work: { ...work, tracks, visualTheme: { ...work.visualTheme, fontFamily: 'smiley-sans' } },
    },
  };
}

const canvasSource = `export function renderFrame({ctx2d:c,localFrame,width,height}){
  const gradient=c.createLinearGradient(0,0,width,height);
  gradient.addColorStop(0,"#305bad");gradient.addColorStop(1,"#fdb830");
  c.fillStyle=gradient;c.fillRect(0,0,width,height);
  c.fillStyle="#112233";c.fillRect(localFrame*10,10,80,80);
}`;

// 记录真实前台槽，不把播放头推进或重复呈现同一张图计为有效换帧。
const observeCanvas = `(() => {
  window.samples=[];
  let previous;
  new MutationObserver(() => {
    const slot=document.querySelector('iframe[data-scene-canvas]');
    const url=slot?.contentDocument?.querySelector('[data-surface-runtime] image')?.getAttribute('href');
    if (!url || previous===slot) return;
    previous=slot;
    samples.push(url);
  }).observe(document.body,{subtree:true,attributes:true,attributeFilter:['data-scene-canvas']});
})()`;

async function checkCanvas(js: (code: string) => Promise<unknown>) {
  const still = await js('samples[0]');
  assert(typeof still === 'string');
  const { work } = previewSnapshot('canvas2d').view;
  const view = { widthPx: 1920, heightPx: 1080, aspectRatio: '16:9' } as const;
  await withRasterizer(view, new AbortController().signal, async (r) => {
    assert(r.callPage);
    const url = await r.callPage(
      'renderSurfaceFrame',
      {
        clipId: 'intro',
        path: 'scenes/test.ts',
        runtime: 'canvas2d',
        frameIndex: 0,
        localFrame: 0,
        totalFrames: 96,
        progress: 0,
        timeSec: 0,
        width: 1920,
        height: 1080,
        fps: work.fps,
        theme: work.visualTheme,
        props: {},
      },
      canvasSource,
    );
    assert(
      nativeImage
        .createFromDataURL(url)
        .toBitmap()
        .equals(nativeImage.createFromDataURL(still).toBitmap()),
    );
  });
  await js("samples=[];document.querySelector('[data-transport=play]').click()");
  await delay(2000);
  // 并行门禁留出调度余量，同时约束实时像素预算，避免退回原尺寸或 WebP。
  const count = await js('new Set(samples).size');
  assert(typeof count === 'number' && count >= 22, '两秒有效画面数 ' + String(count));
  const moving = await js('samples.at(-1)');
  assert(typeof moving === 'string' && moving.startsWith('data:image/png;'));
  const { width } = nativeImage.createFromDataURL(moving).getSize();
  assert(width >= 480 && width <= 960);
}

async function checkPreview(runtime: 'html' | 'canvas2d') {
  let release = () => {};
  const snapshot = new Promise<void>((resolve) => {
    release = resolve;
  }).then(() => previewSnapshot(runtime));
  let captures = 0;
  const win = new BrowserWindow({
    show: false,
    width: 1360,
    height: 800,
    webPreferences: {
      preload: join(process.cwd(), 'preload/index.cjs'),
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  ipcMain.handle('workbench:snapshot', () => snapshot);
  ipcMain.handle('workbench:custom-scene', (_, path: unknown) =>
    runtime === 'canvas2d'
      ? canvasSource
      : typeof path === 'string'
        ? `export function renderFrame({localFrame,theme}){return {html:'<div style="font:400 80px '+theme.fontFamily+'">春山 Film '+localFrame+'<svg width="300" height="120"><text y="80">Film 01234</text></svg></div>'}}`
        : null,
  );
  ipcMain.handle('workbench:film-preview', () => {
    captures++;
  });
  const js = (code: string): Promise<unknown> => win.webContents.executeJavaScript(code);
  try {
    await win.loadFile(join(process.cwd(), 'renderer/renderer/index.html'));
    await js(runtime === 'canvas2d' ? observeCanvas : observe);
    release();
    for (let attempt = 0; attempt < 200; attempt++) {
      if (await js('samples.length > 0')) break;
      await delay(50);
    }
    if (runtime === 'canvas2d') return await checkCanvas(js);
    assert.deepEqual(await js('samples[0] && (({frame,...rest})=>rest)(samples[0])'), {
      sandbox: 'allow-same-origin',
      loaded: true,
      isolated: true,
      distinct: true,
      csp: true,
    });
    assert(await js("samples[0].frame.includes('字幕春山')"));
    await js("document.querySelector('[data-transport=play]').click()");
    await delay(1200);
    assert(
      await js(
        'new Set(samples.map(s=>s.frame)).size >= 3 && samples.every(s=>s.loaded && s.distinct)',
      ),
    );
    assert.equal(captures, 0);
  } finally {
    win.destroy();
    ipcMain.removeHandler('workbench:snapshot');
    ipcMain.removeHandler('workbench:custom-scene');
    ipcMain.removeHandler('workbench:film-preview');
  }
}

/** 用真实导出位图比较字形，避免仅检查 CSS 字符串而漏掉字库加载失败。 */
async function run() {
  await checkPreview('html');
  await checkPreview('canvas2d');
  await withRasterizer(
    { widthPx: 640, heightPx: 360, aspectRatio: '16:9' },
    new AbortController().signal,
    async (r) => {
      const draw = (family: string, text = '春山 Film 012345') =>
        r.capture(
          `<svg width="640" height="360"><text y="120" font-size="60" font-family="${family}">${text}</text></svg>`,
        );
      const samples = new Set<string>();
      for (const { id } of FILM_FONTS) {
        const family = FILM_FONT_STACKS[id];
        assert(family);
        const first = await draw(family);
        samples.add(first.toString('base64'));
        assert(!first.equals(await draw('sans-serif')), id);
        assert(first.equals(await draw(family)), id);
      }
      assert.equal(samples.size, FILM_FONTS.length);
      assert(
        (await draw('inter, noto-sans-sc', '春山')).equals(await draw('noto-sans-sc', '春山')),
      );
    },
  );
}
app
  .whenReady()
  .then(run)
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
