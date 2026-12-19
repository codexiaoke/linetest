import { AcpHostManager } from '../../agent/acp/acp-host.js';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, ipcMain } from 'electron';
import { callDirector, withTemplateWork } from '../fixtures/media-fixtures.js';

app.setPath('userData', process.cwd());

async function run() {
  await withTemplateWork(async (host) => {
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
      const acp = host['current']?.acp;
      assert(acp instanceof AcpHostManager);
      const ask = (rawInput: unknown) =>
        acp.interactions.permission(
          {
            sessionId: 'demo',
            toolCall: {
              toolCallId: 'cmd',
              kind: 'execute',
              title: '检查视频',
              rawInput,
              content: [{ type: 'diff', path: '片名.txt', newText: '不应显示正文' }],
            },
            options: [
              { kind: 'allow_once', optionId: 'allow_once', name: 'Allow' },
              { kind: 'reject_once', optionId: 'reject_once', name: 'Reject' },
            ],
          },
          new AbortController().signal,
        );
      const dock = 'document.querySelector(\'[aria-label="等你确认"]\')';
      const request = ask({
        argv: ['查看', '视频', '--token', 'private-demo', '参数'.repeat(120)],
        cwd: '/示例',
      });
      await wait(dock);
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
          assert(
            await dom(`(()=>{
            const card = ${dock};
            const code = card.querySelector('code');
            return card.scrollWidth<=card.clientWidth+1 && card.getBoundingClientRect().bottom < innerHeight
              && Math.abs(code.clientHeight - 3 * parseFloat(getComputedStyle(code).lineHeight)) < 1;
          })()`),
          );
        }
      }
      assert(await dom('document.body.innerText.includes("导演做好的修改，接受后会出现在这里。")'));
      assert(!(await dom('document.body.innerText.includes("会说话，就会做视频")')));
      const body = await dom(dock + '.innerText');
      assert.match(body, /检查视频.*查看 视频.*在：\/示例.*片名.txt/s);
      assert.doesNotMatch(body, /private-demo|不应显示正文|execute/);
      await wait(
        dock +
          '.querySelector("code")?.scrollHeight > ' +
          dock +
          '.querySelector("code")?.clientHeight',
      );
      await dom(dock + '.querySelector("code").click()');
      await wait(dock + '.querySelector("code").clientHeight > 65');
      await click('为什么问我');
      await wait(dock + '.innerText.includes("Linetest 不会替你决定")');
      await click('拒绝');
      assert.deepEqual((await request).outcome, { outcome: 'selected', optionId: 'reject_once' });
      const missing = ask({});
      await wait(dock + '?.innerText.includes("导演没有说明要运行什么，建议拒绝。")');
      assert.equal(
        await dom(dock + `.querySelector('[data-variant="primary"]').innerText`),
        '拒绝',
      );
      await click('拒绝');
      assert.deepEqual((await missing).outcome, { outcome: 'selected', optionId: 'reject_once' });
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
