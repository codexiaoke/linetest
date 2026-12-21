import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, ipcMain } from 'electron';
import { callDirector, withTemplateWork } from '../fixtures/media-fixtures.js';

app.setPath('userData', process.cwd());

async function run() {
  await withTemplateWork(async (host, directory) => {
    const win = new BrowserWindow({
      show: false,
      width: 1080,
      height: 680,
      useContentSize: true,
      webPreferences: {
        preload: join(process.cwd(), 'preload/index.cjs'),
        backgroundThrottling: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    const reads: string[] = [];
    ipcMain.handle('workbench:snapshot', () => host.getSnapshot());
    ipcMain.handle('workbench:dispatch', (_, request: unknown) => host.dispatch(request));
    ipcMain.handle('workbench:custom-scene', (_, path: string) => {
      reads.push(path);
      return host.readCustomScene(path);
    });
    const unsubscribe = host.subscribe((snapshot) =>
      win.webContents.send('workbench:changed', snapshot),
    );
    const dom = (code: string) => win.webContents.executeJavaScript(code);
    const wait = async (condition: string) => {
      for (let i = 0; i < 200; i++) {
        if (await dom('Boolean(' + condition + ')')) return;
        await delay(25);
      }
      throw Error(condition + ' 超时 ' + (await dom('document.body.innerText')));
    };
    const click = async (label: string) => {
      const button = `[...document.querySelectorAll('button')].find(b=>b.innerText.trim()===${JSON.stringify(label)}&&!b.disabled)`;
      await wait(button);
      await dom(button + '.click()');
    };
    try {
      await win.loadFile(join(process.cwd(), 'renderer/renderer/index.html'));
      await wait(`document.querySelector('[role="textbox"][aria-label="智能体指令"]')`);
      if (process.env.LINETEST_CARD_CASE === 'scene') {
        const result = await callDirector(host, 'write_scene', {
          templateId: 'overlay_vlog_title',
          summary: '加片名',
          track: 'overlay',
          atSec: 0,
          durationSec: 3,
          props: { title: '海边旅行' },
        });
        assert('card' in result && result.card);
        await host.dispatch({ type: 'review_card', action: 'preview', cardId: result.card.cardId });
        await wait(
          `[...document.querySelectorAll('iframe')].some(f=>f.srcdoc.includes('data:image/'))`,
        );
        assert(reads.some((p) => p.startsWith('scenes/.staging/')));
        reads.length = 0;
        await click('接受这张修改');
        await wait(
          'document.body.innerText.includes("已应用修改") || document.body.innerText.includes("撤销这张修改")',
        );
        await delay(250);
        assert.equal(host.getSnapshot().view.status, 'base');
        assert(
          reads.some((p) => p.startsWith('scenes/')),
          JSON.stringify(reads),
        );
        assert(!reads.some((p) => p.includes('.staging')), JSON.stringify(reads));
        assert(!(await dom('document.body.innerText.includes("操作失败")')));
        return;
      }
      const command = process.env.LINETEST_CARD_AGENT;
      assert(command);
      await host.dispatch({
        type: 'set_preferred_agent',
        preferredAgent: { id: 'synthetic', command, args: ['--test-mode', '--recover'] },
      });
      await host.dispatch({ type: 'send_prompt', text: '执行 echo /menuitem/' });
      await host.dispatch({ type: 'send_prompt', text: '拦截清单' });
      const calls = readFileSync(join(directory, 'calls.txt'), 'utf8');
      assert.match(calls, /reply:allow/);
      assert.equal(calls.split('【Linetest 系统说明】').length, 2);
      assert.equal(host.getSnapshot().session.messages.filter((m) => m.role === 'user').length, 2);
      assert.equal(host.getSnapshot().session.queuePaused, false);
      const system = `document.querySelector('[data-role="system"]')`;
      await wait(system + '?.innerText.includes("linetest.json")');
      for (const [requestedWidth, requestedHeight] of [
        [1440, 831],
        [1080, 680],
      ] as const) {
        win.setContentSize(requestedWidth, requestedHeight);
        const [width = 0, height = 0] = win.getContentSize();
        const tolerance = process.platform === 'win32' ? 2 : 0;
        assert.ok(
          Math.abs(width - requestedWidth) <= tolerance &&
            Math.abs(height - requestedHeight) <= tolerance,
        );
        for (const uiTheme of ['dark', 'light'] as const) {
          await host.dispatch({ type: 'set_ui_theme', uiTheme });
          await wait(
            `innerWidth===${width} && innerHeight===${height} && document.querySelector('#workbench').dataset.theme==='${uiTheme}'`,
          );
          assert(!(await dom(`Boolean(document.querySelector('[aria-label="等你确认"]'))`)));
          assert(
            await dom(
              `(()=>{const note=${system}; return note.scrollWidth<=note.clientWidth+1 && note.innerText.includes('edit_timeline')})()`,
            ),
          );
        }
      }
    } finally {
      unsubscribe();
      win.destroy();
    }
  });
}
void app
  .whenReady()
  .then(run)
  .then(
    () => app.exit(0),
    (error: unknown) => {
      console.error(error);
      app.exit(1);
    },
  );
