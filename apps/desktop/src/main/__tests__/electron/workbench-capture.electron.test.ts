import { execFile } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { WorkbenchSnapshotSchema } from '@linetest/contracts';
import { it } from 'vitest';
import { fixture } from '../../../renderer/shared/testing/fixture.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
const appFiles = (name: string) =>
  fileURLToPath(new URL('../../../../out/' + name, import.meta.url));

it.skipIf(!electron)(
  '托盘录屏 IPC 先关闭导出或课程弹窗，并把焦点及 inert 交给唯一的录屏选择器',
  async () => {
    if (!electron) return;
    const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'lt-capture-dialog-'));
    try {
      const { view, ...rest } = fixture('base');
      if (view.status === 'empty') throw new Error('缺少作品快照');
      const courseDirectory = join(root, 'course');
      const title = '合成录屏课程';
      const timestamp = '2026-12-09T00:00:00.000Z';
      const snapshot = WorkbenchSnapshotSchema.parse({
        ...rest,
        view: { ...view, workDirectory: join(courseDirectory, 'intro') },
        course: {
          courseDirectory,
          course: {
            schemaVersion: 1,
            metadata: { id: 'course', title, createdAt: timestamp, updatedAt: timestamp },
            styleTemplate: {
              visualTheme: view.work.visualTheme,
              aspectRatio: view.work.aspectRatio,
              fps: view.work.fps,
            },
            episodes: [{ id: 'intro', title: '课节', relativeDir: 'intro', order: 0 }],
          },
          activeEpisodeId: 'intro',
          episodes: [
            {
              episodeId: 'intro',
              title: '课节',
              relativeDir: 'intro',
              order: 0,
              exists: true,
              durationTicks: 60000,
              clipCount: 1,
              needsReviewCount: 0,
              unconfirmedLicenseCount: 0,
            },
          ],
        },
      });
      const script = join(root, 'capture-dialog.cjs');
      writeFileSync(
        script,
        `
      const { app, BrowserWindow, ipcMain } = require('electron');
      const { deepStrictEqual, equal } = require('node:assert/strict');
      const { setTimeout: delay } = require('node:timers/promises');
      app.setPath('userData', __dirname);
      ipcMain.handle('workbench:snapshot', () => (${JSON.stringify(snapshot)}));
      ipcMain.handle('workbench:preflight-export', () => ({ ok: true, issues: [] }));
      ipcMain.handle('workbench:capture-windows', () => []);
      app.whenReady().then(async () => {
        const window = new BrowserWindow({
          show: false,
          webPreferences: {
            preload: ${JSON.stringify(appFiles('preload/index.cjs'))},
            backgroundThrottling: false,
            sandbox: true,
            contextIsolation: true,
          },
        });
        await window.loadFile(${JSON.stringify(appFiles('renderer/renderer/index.html'))});
        const run = (fn, ...args) => window.webContents.executeJavaScript(
          '(' + String(fn) + ')(...' + JSON.stringify(args) + ')',
        );
        async function waitFor(predicate, desc) {
          for (let i = 0; i < 200; i++) {
            const value = await predicate();
            if (value) return value;
            await delay(25);
          }
          throw new Error('等待页面状态超时 ' + desc);
        }
        // 在真实 Chromium DOM 中检查 portal 卸载、inert 所有权与焦点恢复。
        const readDialogs = () => run(() => {
          const dialogs = [...document.querySelectorAll('[aria-modal="true"]')];
          const home = document.querySelector('button[aria-label="首页"]');
          return {
            titles: dialogs.map((dialog) => dialog.querySelector('h2')?.textContent),
            backgroundInert: Boolean(home?.closest('[inert]')),
            modalInert: dialogs.some((dialog) => dialog.closest('[inert]')),
            modalFocused: dialogs.some((dialog) => dialog.contains(document.activeElement)),
          };
        });
        for (const [trigger, title] of [
          ['导出 MP4', '导出 MP4'],
          ['切换课节与课程管理', ${JSON.stringify(title)}],
        ]) {
          await waitFor(() => run((label) => {
            const button = [...document.querySelectorAll('button')].find(
              (button) => button.getAttribute('aria-label') === label || button.textContent.trim() === label,
            );
            if (!button) return false;
            button.click();
            return true;
          }, trigger), trigger);
          const status = await waitFor(async () => {
            const value = await readDialogs();
            return value.titles.includes(title) && value;
          }, title);
          deepStrictEqual(status.titles, [title]);
          window.webContents.send('workbench:desktop-action', 'start_capture');
          const capture = await waitFor(async () => {
            const value = await readDialogs();
            return value.titles.includes('拍演示') && value;
          }, '拍演示');
          deepStrictEqual(capture, {
            titles: ['拍演示'], backgroundInert: true, modalInert: false, modalFocused: true,
          });
          await run(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
          const closed = await waitFor(async () => {
            const value = await readDialogs();
            return value.titles.length === 0 && value;
          }, '关闭录屏选择器');
          equal(closed.backgroundInert, false);
        }
        app.exit(0);
      }).catch((error) => { console.error(error); app.exit(1); });
      `,
      );
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      await promisify(execFile)(electron, [script], {
        env,
        timeout: 25_000,
        killSignal: 'SIGKILL',
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  30_000,
);
