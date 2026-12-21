import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, ipcMain } from 'electron';
import { ClipSchema, type WorkDocument } from '@linetest/contracts';
import { fixture } from '../../../renderer/shared/testing/fixture.js';
import { prepareOffscreenFrames, withRasterizer } from '../../domains/export/offscreen-renderer.js';
import { loadCompiledCustomScene } from '../../infra/media/custom-scene-compiler.js';
import { coreDomain } from '../../infra/ports.js';

const root = process.cwd();
const path = 'scenes/demo.ts';
const viewport = { aspectRatio: '16:9', widthPx: 640, heightPx: 360 } as const;

function createWork() {
  const work = coreDomain.create('点击保存', '16:9');
  mkdirSync(join(root, 'scenes'));
  writeFileSync(
    join(root, path),
    `
    export function pointerPath(){
      return [{at:0,x:0.1,y:0.2},{at:1/30,target:'save',click:true}];
    }
    export function renderFrame({ui}) {
      const down = ui.pressed('save');
      return {
        html:'<div data-lt-id="save" title="原稿">' + (down?'已按下':'保存') + '</div>',
        css:'div{position:absolute;left:40%;top:45%;width:20%;height:10%;background:coral;will-change:transform}',
        camera:{x:0.5,y:0.5,zoom:down?3:1}
      };
    }`,
  );
  work.tracks[0]?.clips.push(
    ClipSchema.parse({
      id: 'ui',
      title: '保存',
      range: { startTick: 0, endTick: 60_000 },
      activeTakeId: 'original',
      takes: [
        {
          id: 'original',
          label: '演示',
          payload: { kind: 'custom_scene', path, runtime: 'html' },
        },
      ],
    }),
  );
  return work;
}

async function checkWorkbench(work: WorkDocument) {
  const base = fixture('base');
  const snapshot = {
    ...base,
    session: { ...base.session, messages: [] },
    view: { status: 'base', workDirectory: root, work, timeline: coreDomain.resolve(work) },
  };
  const original = loadCompiledCustomScene(root, path, 'html');
  let source = original;
  ipcMain.handle('workbench:snapshot', () => snapshot);
  ipcMain.handle('workbench:custom-scene', (_, file: string) =>
    file.includes('.staging/') ? source : original,
  );
  const win = new BrowserWindow({
    show: false,
    width: 1360,
    height: 800,
    webPreferences: {
      preload: join(root, 'preload/index.cjs'),
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  async function waitForText(text: string) {
    for (let i = 0; i < 150; i++) {
      const html = await win.webContents.executeJavaScript(
        'document.querySelector("iframe[data-scene-canvas]")?.srcdoc',
      );
      if (html?.includes(text) && html.includes('data-lt-pointer')) return;
      await delay(30);
    }
    throw Error('工作台未显示' + text);
  }
  try {
    await win.loadFile(join(root, 'renderer/renderer/index.html'));
    await waitForText('保存');
    await win.webContents.executeJavaScript(
      'document.querySelector("[aria-label=下一帧]").click()',
    );
    await waitForText('已按下');
    // 拒绝后再提同名文件，两张卡的暂存路径相同，试看必须换用新源码。
    const view = structuredClone(snapshot.view);
    const payload = view.work.tracks[0]?.clips[0]?.takes[0]?.payload;
    assert(payload?.kind === 'custom_scene');
    payload.path = 'scenes/.staging/demo.ts';
    for (const [cardId, label] of [
      ['first', '第一版'],
      ['second', '第二版'],
    ] as const) {
      source = original.replace('原稿', label);
      win.webContents.send('workbench:changed', {
        ...snapshot,
        view: { ...view, status: 'preview', cardId },
      });
      await waitForText(label);
      win.webContents.send('workbench:changed', snapshot);
      await waitForText('原稿');
    }
  } finally {
    ipcMain.removeHandler('workbench:snapshot');
    ipcMain.removeHandler('workbench:custom-scene');
    win.destroy();
  }
}

async function checkExport(work: WorkDocument) {
  const signal = new AbortController().signal;
  const frames = await prepareOffscreenFrames(work, viewport, signal, { directory: root });
  await withRasterizer(viewport, signal, async (raster) => {
    // 第 2 帧已越过点击时刻，必须在真实离屏页测量抵达时的按钮位置。
    const initial = await frames.at(0, 'export', raster.callPage);
    const pressed = await frames.at(2, 'export', raster.callPage);
    const page = BrowserWindow.getAllWindows().find((win) =>
      win.webContents.isOffscreen(),
    )?.webContents;
    assert(page);
    const draw = async (html: string, zoom: 1 | 3) => {
      const png = await raster.capture(html);
      const result = await page.executeJavaScript(`(() => {
        const target = document.querySelector('[data-lt-id=save]');
        const rect = target.getBoundingClientRect();
        const pointer = document.querySelector('[data-lt-pointer]').getBoundingClientRect();
        return {
          width: rect.width, pointer: [pointer.left, pointer.top],
          willChange: getComputedStyle(target).willChange,
          ripple: Boolean(document.querySelector('[data-lt-ripple]')),
        };
      })()`);
      assert.deepEqual(result, {
        width: 128 * zoom,
        pointer: zoom === 3 ? [320, 180] : [64, 72],
        willChange: 'transform',
        ripple: zoom === 3,
      });
      return png;
    };
    const a = await draw(pressed.html, 3);
    const b = await draw(initial.html, 1);
    assert(!a.equals(b));
    assert(a.equals(await draw(pressed.html, 3)));
  });
}

app.setPath('userData', root);
app.on('window-all-closed', () => {});
app
  .whenReady()
  .then(async () => {
    const work = createWork();
    await checkWorkbench(work);
    await checkExport(work);
    app.exit(0);
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
