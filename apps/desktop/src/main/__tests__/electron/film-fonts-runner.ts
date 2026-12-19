import assert from 'node:assert/strict';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fixture } from '../../../renderer/shared/testing/fixture.js';
import { app, BrowserWindow, ipcMain } from 'electron';
import { FILM_FONTS, FILM_FONT_STACKS } from '@linetest/contracts';
import { createFilmPreview, withRasterizer } from '../../domains/export/index.js';

app.setPath('userData', process.cwd());
app.on('window-all-closed', () => {});

/** 从工作台快照进入预览，确保首份可见帧只包含已绘制的图片。 */
async function checkPreview() {
  const base = fixture('base');
  assert(base.view.status === 'base');
  const work = base.view.work;
  const snapshot = {
    ...base,
    view: {
      ...base.view,
      work: { ...work, visualTheme: { ...work.visualTheme, fontFamily: 'smiley-sans' } },
    },
  };
  const preview = createFilmPreview();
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
  ipcMain.handle('workbench:film-preview', (_, input: unknown) => preview.render(input));
  try {
    await win.loadFile(join(process.cwd(), 'renderer/renderer/index.html'));
    for (let attempt = 0; attempt < 200; attempt++) {
      const src: unknown = await win.webContents.executeJavaScript(
        'document.querySelector("iframe[data-scene-canvas]")?.srcdoc',
      );
      if (typeof src === 'string' && src.includes('<svg')) {
        assert(src.includes('data:image/png;base64,'));
        assert(!src.includes('smiley-sans'));
        return;
      }
      await delay(50);
    }
    throw new Error('成片字体预览未就绪');
  } finally {
    win.destroy();
    preview.dispose();
    ipcMain.removeHandler('workbench:snapshot');
    ipcMain.removeHandler('workbench:film-preview');
  }
}

/** 用真实导出位图比较字形，避免仅检查 CSS 字符串而漏掉字库加载失败。 */
async function run() {
  await checkPreview();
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
