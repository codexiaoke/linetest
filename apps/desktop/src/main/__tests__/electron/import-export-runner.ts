import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, ipcMain, nativeImage } from 'electron';
import { AppConfigStore } from '../../infra/config/config-store.js';
import { exportWorkToMp4 } from '../../domains/export/media-exporter.js';
import type { WorkbenchHostController } from '../../workbench/workbench-controller.js';
import { acceptEdit, currentWork, withMediaWork, tone } from '../fixtures/media-fixtures.js';

const ffmpeg = process.env.LINETEST_FFMPEG_PATH;
function picture(file: string, color: number) {
  writeFileSync(
    file,
    nativeImage
      .createFromBitmap(Buffer.from([color, 0, 255, 255]), { width: 1, height: 1 })
      .toPNG(),
  );
}

// 使用实际构建的工作台和隔离预加载脚本，主进程仅接入本用例需要的临时作品接口。
async function openWindow(host: WorkbenchHostController) {
  const win = new BrowserWindow({
    width: 1360,
    height: 900,
    show: false,
    webPreferences: {
      preload: join(process.cwd(), 'preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });
  const page = win.webContents;
  ipcMain.handle('workbench:snapshot', () => host.getSnapshot());
  ipcMain.handle('workbench:dispatch', (_, raw: unknown) => host.dispatch(raw));
  ipcMain.handle('workbench:asset', (_, raw: unknown) => host.readAsset(raw));
  ipcMain.handle('workbench:preflight-export', (_, raw: unknown) => host.preflightExport(raw));
  const stop = host.subscribe((snapshot) => page.send('workbench:changed', snapshot));
  const run = (expression: string): Promise<unknown> => page.executeJavaScript(expression);
  async function wait(expression: string) {
    for (let i = 0; i < 240; i++) {
      if (await run(expression)) return;
      await delay(25);
    }
    throw new Error(expression + ' 等待超时 ' + String(await run('document.body.innerText')));
  }
  const click = (text: string) =>
    wait(`(() => {
    const button = Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(text)} && !b.disabled);
    if (!button) return false;
    button.click(); return true;
  })()`);
  await win.loadFile(join(process.cwd(), 'renderer/renderer/index.html'));
  return {
    page,
    wait,
    run,
    click,
    close() {
      stop();
      for (const name of ['snapshot', 'dispatch', 'asset', 'preflight-export'])
        ipcMain.removeHandler('workbench:' + name);
      win.destroy();
    },
  };
}

async function checkImport() {
  const paths: string[] = [];
  await withMediaWork(
    async (host, _, root) => {
      const first = join(root, '第一张.PNG'),
        second = join(root, '第二张.png'),
        third = join(root, '第三张.png');
      const sound = join(root, '原声.wav'),
        invalid = join(root, '笔记.txt'),
        folder = join(root, '目录.mp4');
      picture(first, 0);
      picture(second, 128);
      picture(third, 255);
      writeFileSync(sound, tone());
      writeFileSync(invalid, '临时测试');
      mkdirSync(folder);
      paths.push(first, invalid, second, first);
      const { page, click, wait, close } = await openWindow(host);
      try {
        await click('素材');
        await wait(
          `document.querySelector('[aria-controls="resource-drawer"][aria-label="素材"]')?.getAttribute('aria-pressed')==='true'`,
        );
        await click('导入素材');
        await wait("document.body.innerText.includes('1 个文件格式不支持')");
        assert.equal(currentWork(host).assets.length, 2);
        await wait(
          `!!document.querySelector('[aria-controls="resource-drawer"][aria-label="审校"]')`,
        );
        // Chromium 交付的磁盘 File 才能通过 webUtils 获取路径。使用真实拖放事件覆盖嵌套落点。
        page.debugger.attach();
        const data = { items: [], files: [third, sound, folder, invalid], dragOperationsMask: 1 };
        const drag = (type: string, x: number) =>
          page.debugger.sendCommand('Input.dispatchDragEvent', { type, x, y: 215, data });
        await drag('dragEnter', 650);
        await drag('dragOver', 650);
        await drag('drop', 650);
        await delay(120);
        assert.equal(currentWork(host).assets.length, 2);
        for (const [theme, label] of [
          ['light', '浅色'],
          ['dark', '深色'],
        ] as const) {
          await host.dispatch({ type: 'set_ui_theme', uiTheme: theme });
          await wait(`document.querySelector('#workbench').dataset.theme==='${theme}'`);
          await drag('dragEnter', 135);
          await drag('dragOver', 135);
          await wait("document.body.innerText.includes('松开导入到素材库')");
          if (label === '浅色') {
            await drag('dragOver', 650);
            await wait("!document.body.innerText.includes('松开导入到素材库')");
            await drag('dragCancel', 650);
          } else await drag('drop', 135);
        }
        await wait("document.body.innerText.includes('2 个文件格式不支持')");
        const work = currentWork(host);
        assert.equal(work.assets.length, 4);
        assert(work.assets.every((a) => a.licenseStatus === 'owned'));
        assert(work.tracks.every((t) => !t.clips.length));
        const audio = work.assets.find((a) => a.kind === 'audio');
        assert(audio && host.getSnapshot().assetAnalysis[audio.id]);
      } finally {
        close();
      }
    },
    {
      chooseRequestFiles: async (options) => {
        assert.deepEqual(options.properties, ['openFile', 'multiSelections']);
        return paths;
      },
    },
  );
}

async function checkExport() {
  assert(ffmpeg);
  const compactExports: boolean[] = [];
  await withMediaWork(
    async (host, directory, root) => {
      const image = join(root, '画面.png'),
        sound = join(root, '人声.wav');
      picture(image, 85);
      execFileSync(ffmpeg, [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=1.2',
        '-af',
        'volume=0.5',
        sound,
      ]);
      await host.dispatch({ type: 'import_asset', filePaths: [image, sound] });
      // 新导入默认自有。显式改为待确认后，继续验证导出页的来源提醒和文件名脱敏。
      assert(currentWork(host).assets.every((a) => a.licenseStatus === 'owned'));
      await host.dispatch({
        type: 'commands',
        commands: currentWork(host).assets.map((asset) => ({
          type: 'update_asset',
          asset: { ...asset, licenseStatus: 'unconfirmed' },
        })),
      });
      const commands = currentWork(host).assets.map((asset) => ({
        type: 'add_clip',
        trackId: asset.kind === 'image' ? 'main' : 'voice',
        clip: {
          id: asset.kind,
          title: asset.kind,
          range: { startTick: 0, endTick: 72000 },
          activeTakeId: 'a',
          takes: [
            {
              id: 'a',
              label: '合成',
              payload:
                asset.kind === 'image'
                  ? { kind: 'media', assetId: asset.id }
                  : { kind: 'narration', text: '音量测试', words: [], assetId: asset.id },
            },
          ],
        },
      }));
      await acceptEdit(host, 'edit_timeline', { summary: '测试导出', commands });
      const { click, wait, run, page, close } = await openWindow(host);
      const loudnessLabel = '音量统一到适合发布的响度（推荐）';
      const checked = (label: string, enabled: boolean) =>
        wait(
          `[...document.querySelectorAll('[role=checkbox]')].find(el=>el.textContent.trim()===${JSON.stringify(label)})?.getAttribute('aria-checked')==='${enabled}'`,
        );
      async function finished(n: number) {
        for (let i = 0; i < 600; i++) {
          const jobs = host.getSnapshot().jobs.filter((job) => job.kind === 'export');
          assert(!jobs.some((job) => job.state.status === 'failed'), JSON.stringify(jobs));
          if (jobs.filter((job) => job.state.status === 'completed').length === n) return;
          await delay(40);
        }
        throw new Error('导出超时');
      }
      try {
        await click('导出 MP4');
        await checked(loudnessLabel, true);
        await checked('小体积', false);
        await wait("document.querySelector('input[name=output]')?.spellcheck===false");
        await click('有 2 个素材还没标注来源（自己拍的可以忽略），不影响导出');
        await wait(
          "document.querySelector('[aria-label=导出前检查]').innerText.includes('画面.png')",
        );
        assert.equal(
          await run(
            `document.querySelector('[aria-label=导出前检查]').innerText.includes(${JSON.stringify(root)})`,
          ),
          false,
        );
        await click('开始导出');
        await finished(1);
        const path = join(directory, 'exports', '字幕 A.mp4');
        const first = readFileSync(path);
        if (process.platform !== 'win32')
          assert.equal(statSync(path).mode & 0o777, 0o644 & ~process.umask());
        const loudness = (file: string) => {
          const analysis = spawnSync(
            ffmpeg,
            ['-i', file, '-af', 'loudnorm=print_format=json', '-f', 'null', '-'],
            { encoding: 'utf8' },
          );
          assert.equal(analysis.status, 0);
          return Number(/"input_i"\s*:\s*"([^"]+)"/.exec(analysis.stderr)?.[1]);
        };
        const lufs = loudness(path);
        assert(Math.abs(lufs + 16) < 1, String(lufs));
        await click(loudnessLabel);
        await checked(loudnessLabel, false);
        const store = new AppConfigStore(join(root, 'config'));
        assert.equal(store.read().defaultExportPreset.normalizeLoudness, false);
        if (process.platform !== 'win32') assert.equal(statSync(store.path).mode & 0o777, 0o600);
        await page.loadFile(join(process.cwd(), 'renderer/renderer/index.html'));
        await click('导出 MP4');
        await checked(loudnessLabel, false);
        await click('小体积');
        await checked('小体积', true);
        await run("document.querySelector('[aria-label=同时导出横竖双版]').click()");
        await click('加入双版队列');
        await finished(3);
        assert.deepEqual(compactExports, [false, true, true]);
        assert(first.equals(readFileSync(path)));
        for (const name of ['字幕 A (2).mp4', '字幕 A（竖屏）.mp4'])
          assert(statSync(join(directory, 'exports', name)).size > 0);
        assert(loudness(join(directory, 'exports', '字幕 A (2).mp4')) < -22);
      } finally {
        close();
      }
    },
    {
      exportWork: (...args) => {
        compactExports.push(args[2].compact === true);
        return exportWorkToMp4(...args);
      },
    },
  );
}
app.setPath('userData', process.cwd());
app.on('window-all-closed', () => {});
app
  .whenReady()
  .then(() => (process.env.LT_SCENARIO === 'import' ? checkImport() : checkExport()))
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
