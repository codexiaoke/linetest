import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, ipcMain } from 'electron';
import { DesktopRequestSchema, formatShortCardId } from '@linetest/contracts';
import { exportWorkToMp4 } from '../../domains/export/media-exporter.js';
import { acceptEdit, currentWork, voiceClip, withMediaWork } from '../fixtures/media-fixtures.js';

async function run() {
  const ffmpeg = process.env.LINETEST_FFMPEG_PATH;
  assert(ffmpeg);
  await withMediaWork(async (host, directory) => {
    const win = new BrowserWindow({
      show: false,
      width: 1360,
      height: 900,
      webPreferences: {
        preload: join(process.cwd(), 'preload/index.cjs'),
        backgroundThrottling: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    ipcMain.handle('workbench:snapshot', () => host.getSnapshot());
    ipcMain.handle('workbench:dispatch', (_, request: unknown) =>
      host.dispatch(DesktopRequestSchema.parse(request)),
    );
    const stop = host.subscribe((snapshot) => win.webContents.send('workbench:changed', snapshot));
    const edit = (summary: string, command: unknown) =>
      acceptEdit(host, 'propose_timeline_edit', { summary, commands: [command] });
    const render = async (name: string) => {
      const work = currentWork(host);
      const output = join(directory, 'exports', name + '.mp4');
      await exportWorkToMp4(
        work,
        directory,
        { aspectRatio: '16:9', format: 'mp4', widthPx: 320, heightPx: 180, fps: work.fps },
        { outputPath: output, signal: new AbortController().signal, ffmpegPath: ffmpeg },
      );
      return execFileSync(
        ffmpeg,
        ['-nostdin', '-v', 'error', '-i', output, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'],
        { maxBuffer: 3 * 1024 * 1024 },
      );
    };
    try {
      const clip = { ...voiceClip('line', '海上日出', 0), range: { startTick: 0, endTick: 24000 } };
      await edit('新增字幕', { type: 'add_clip', trackId: 'cue', clip });
      const first = host.getSnapshot().view;
      const expected = await render('first');
      const second = await edit('修改字幕', {
        type: 'edit_take',
        clipId: 'line',
        takeId: 'a',
        text: '夜幕下的灯塔',
      });
      assert(second.card);
      const changed = await render('second');
      assert.equal(expected.length, 320 * 180 * 3 * 12);
      assert(!expected.equals(changed));
      await win.loadFile(join(process.cwd(), 'renderer/renderer/index.html'));
      const label = '已撤销 ' + formatShortCardId(second.card.cardId);
      // 真实点击折叠条内的撤销按钮，验证预加载桥、禁用提示、主进程提交与工作台回显。
      const click = `(() => {
        const buttons = Array.from(document.querySelectorAll('button'));
        const undo = buttons.filter(b => b.textContent === '撤销这张修改');
        if (!undo.length) {
          buttons.filter(b => b.textContent.includes('已应用') && b.getAttribute('aria-expanded') === 'false').forEach(b=>b.click());
          return false;
        }
        if (undo.length !== 2 || !undo[0].disabled || !undo[0].title.includes('${formatShortCardId(second.card.cardId)}') || undo[1].disabled) return false;
        undo[1].click();
        return true;
      })()`;
      let clicked = false;
      for (let i = 0; i < 160; i++) {
        if (!clicked) clicked = Boolean(await win.webContents.executeJavaScript(click));
        else if (
          await win.webContents.executeJavaScript(`document.body.innerText.includes('${label}')`)
        )
          break;
        await delay(30);
      }
      assert(clicked, String(await win.webContents.executeJavaScript('document.body.innerText')));
      assert(
        await win.webContents.executeJavaScript(`document.body.innerText.includes('${label}')`),
      );
      assert.deepEqual(host.getSnapshot().view, first);
      const restored = await render('restored');
      assert(expected.equals(restored), '撤销后导出画面不一致');
      console.info(JSON.stringify({ frames: restored.length / (320 * 180 * 3), restored: true }));
    } finally {
      stop();
      ipcMain.removeHandler('workbench:snapshot');
      ipcMain.removeHandler('workbench:dispatch');
      win.destroy();
    }
  });
}

app.setPath('userData', process.cwd());
app.on('window-all-closed', () => {});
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
