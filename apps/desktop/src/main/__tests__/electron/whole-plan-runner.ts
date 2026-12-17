import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, ipcMain, nativeImage } from 'electron';
import { DesktopRequestSchema, formatShortCardId, VideoToolSchemas } from '@linetest/contracts';
import { exportWorkToMp4 } from '../../domains/export/media-exporter.js';
import { OffscreenFrameInspector } from '../../domains/export/offscreen-renderer.js';
import { sha256 } from '../../infra/media/scene-files.js';
import {
  applyFixture,
  callDirector,
  currentWork,
  withMediaWork,
} from '../fixtures/media-fixtures.js';
import type { WorkbenchHostController } from '../../workbench/workbench-controller.js';

const plan = '海岸来信';
async function propose(host: WorkbenchHostController) {
  const start = VideoToolSchemas.edit_timeline.output.parse(
    await callDirector(host, 'edit_timeline', {
      plan,
      summary: '以日落画面开场',
      // 由首卡创建专用包装轨，后续外框卡引用它，保留拒绝首卡时的级联撤回。
      commands: [
        { type: 'add_track', track: { id: 'phone', kind: 'overlay', title: '手机包装' } },
        {
          type: 'add_clip',
          trackId: 'main',
          clip: {
            id: 'sunset',
            title: '日落',
            range: { startTick: 0, endTick: 60000 },
            activeTakeId: 'a',
            takes: [{ id: 'a', label: '日落', payload: { kind: 'media', assetId: 'sky' } }],
          },
        },
      ],
    }),
  );
  assert('card' in start);
  const first = start.card;
  const second = VideoToolSchemas.write_scene.output.parse(
    await callDirector(host, 'write_scene', {
      plan,
      summary: '把日落画面放进手机屏幕',
      templateId: 'overlay_phone_mockup',
      track: 'phone',
      atSec: 0,
      durationSec: 1,
    }),
  ).card;
  assert.deepEqual(second?.plan?.dependsOn, [first.cardId]);
  const music = VideoToolSchemas.edit_timeline.output.parse(
    await callDirector(host, 'edit_timeline', {
      plan,
      summary: '铺上轻快的海边配乐',
      ops: [{ op: 'set_audio', bgm: { presetId: 'coastal_breeze' } }],
    }),
  );
  assert('card' in music);
  const third = music.card;
  assert.deepEqual(third.plan?.dependsOn, []);
  assert(second && first.plan);
  return { first, second, third, planId: first.plan.id };
}

async function verifyExport(host: WorkbenchHostController, directory: string) {
  const ffmpeg = process.env.LINETEST_FFMPEG_PATH;
  assert(ffmpeg);
  const work = currentWork(host);
  const output = join(directory, 'exports', 'accepted.mp4');
  await exportWorkToMp4(
    work,
    directory,
    { aspectRatio: '16:9', format: 'mp4', widthPx: 640, heightPx: 360, fps: work.fps },
    { outputPath: output, signal: new AbortController().signal, ffmpegPath: ffmpeg },
  );
  const extract = (...args: string[]) =>
    execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-i', output, ...args, '-']);
  const frame = extract('-ss', '0.5', '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo');
  // 合成原图中心是橘红色，套手机模板后它只应出现在屏幕内，顶部听筒遮挡屏幕的一小段。
  const red = (x: number, y: number) => frame.readUInt8((y * 640 + x) * 3);
  assert(
    red(320, 180) > 200 && red(300, 40) < 100 && red(80, 180) < 150,
    '主画面未正确进入手机屏幕',
  );
  const audio = extract('-vn', '-ac', '1', '-f', 's16le');
  let peak = 0;
  for (let i = 0; i < audio.length; i += 2) peak = Math.max(peak, Math.abs(audio.readInt16LE(i)));
  assert(peak > 100, '底乐静音');
  const folder = process.env.LT_PLAN_SCREENSHOTS;
  if (folder)
    writeFileSync(
      join(folder, 'export.png'),
      extract('-ss', '0.5', '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe'),
    );
  console.info(
    JSON.stringify({
      center: red(320, 180),
      outside: red(80, 180),
      peak,
      frames: work.tracks.map((t) => t.clips.length),
    }),
  );
}

async function run() {
  await withMediaWork(
    async (host, _, root) => {
      const directory = join(root, 'coast');
      await host.dispatch({ type: 'create_work', directory, title: plan });
      const win = new BrowserWindow({
        show: false,
        width: 1440,
        height: 1000,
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
      ipcMain.handle('workbench:asset', (_, id: unknown) => host.readAsset(id));
      ipcMain.handle('workbench:custom-scene', (_, path: unknown) => host.readCustomScene(path));
      const stop = host.subscribe((snapshot) =>
        win.webContents.send('workbench:changed', snapshot),
      );
      const evaluate = (code: string) => win.webContents.executeJavaScript(code);
      const wait = async (code: string) => {
        for (let i = 0; i < 140; i++) {
          if (await evaluate(code)) return;
          await delay(40);
        }
        throw Error(code + '，界面为 ' + String(await evaluate('document.body.innerText')));
      };
      const click = (text: string, index = 0) =>
        wait(`(()=>{
      const button=Array.from(document.querySelectorAll('button')).filter(b=>b.textContent.trim()===${JSON.stringify(text)})[${index}];
      if(!button||button.disabled)return false;
      button.click();return true;
    })()`);
      const shot = async (name: string) => {
        const folder = process.env.LT_PLAN_SCREENSHOTS;
        if (!folder) return;
        await delay(280);
        writeFileSync(join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG());
      };
      try {
        const image = nativeImage
          .createFromBitmap(Buffer.alloc(64 * 64 * 4, Buffer.from([52, 104, 244, 255])), {
            width: 64,
            height: 64,
          })
          .toPNG();
        const path = 'assets/sky.png';
        writeFileSync(join(directory, path), image);
        applyFixture(host, {
          type: 'register_asset',
          asset: {
            id: 'sky',
            kind: 'image',
            location: { kind: 'archived', path },
            sha256: sha256(image),
            licenseStatus: 'owned',
          },
        });
        await host.dispatch({ type: 'set_ui_theme', uiTheme: 'dark' });
        const { first, second, third, planId } = await propose(host);
        const sample = async (selector: object) => {
          const result = VideoToolSchemas.preview_canvas.output.parse(
            await callDirector(host, 'preview_canvas', {
              atSec: [0.5],
              aspectRatio: '16:9',
              ...selector,
            }),
          );
          assert('frames' in result);
          const frame = result.frames[0];
          assert(frame && 'image' in frame && frame.image);
          return sha256(frame.image.data);
        };
        const single = await sample({ cardId: first.cardId });
        const composed = await sample({ cardId: second.cardId });
        assert.notEqual(composed, single);
        assert.equal(await sample({ planId }), composed);
        const storyboard = await callDirector(host, 'preview_canvas', {
          planId,
          clipId: 'sunset',
          sampleCount: 2,
        });
        assert('frames' in storyboard && storyboard.frames.length === 2);
        const movie = await callDirector(host, 'preview_canvas', {
          video: true,
          planId,
          clipId: 'sunset',
        });
        assert('hasAudio' in movie && movie.hasAudio && movie.durationSec === 1);
        assert.equal(currentWork(host).tracks.flatMap((t) => t.clips).length, 0);
        await win.loadFile(join(process.cwd(), 'renderer/renderer/index.html'));
        win.webContents.setZoomFactor(0.86);
        await wait("document.body.innerText.includes('接受整片方案（3 张）')");
        await shot('dark');
        await click('试看方案');
        await wait("document.body.innerText.includes('正在试看整片方案')");
        // 预加载桥异步拉取图片和暂存源码，等监视器真正呈现橘色屏幕再切回原片。
        let visible = false;
        for (let i = 0; i < 30 && !visible; i++) {
          await delay(100);
          const pixels = (await win.webContents.capturePage()).resize({ width: 480 }).toBitmap();
          let orange = 0;
          for (let j = 0; j < pixels.length; j += 4)
            if (
              pixels.readUInt8(j + 2) > 210 &&
              pixels.readUInt8(j + 1) < 150 &&
              pixels.readUInt8(j) < 95
            )
              orange++;
          visible = orange > 2200;
        }
        await shot('preview');
        assert(visible, '方案试看未加载主画面');
        await click('看原片');
        await click('展开细看');
        const dependency = '需先接受 ' + formatShortCardId(first.cardId);
        await click(dependency);
        await wait("document.activeElement.id==='plan-member-" + first.cardId + "'");
        await shot('dark-expanded');
        await host.dispatch({ type: 'set_ui_theme', uiTheme: 'light' });
        await shot('light-expanded');
        await click('收起详情');
        await shot('light');
        await click('展开细看');
        await click('拒绝');
        await wait("document.body.innerText.includes('接受整片方案（1 张）')");
        const status = (id: string) => host['current']?.editor.log.card(id).card.status;
        assert.equal(status(second.cardId), 'withdrawn');
        assert.equal(status(third.cardId), 'pending');
        await shot('rejected');
        await click('接受');
        await wait("document.body.innerText.includes('已结束')");
        assert.equal(status(third.cardId), 'accepted');
        await host.dispatch({ type: 'undo' });
        await propose(host);
        await click('接受整片方案（3 张）');
        await wait("document.body.innerText.includes('已接受整片方案')");
        await shot('accepted');
        await verifyExport(host, directory);
      } finally {
        stop();
        win.destroy();
      }
    },
    {
      frames: new OffscreenFrameInspector(),
      exportWork: (work, dir, preset, options) =>
        exportWorkToMp4(work, dir, preset, {
          ...options,
          ffmpegPath: process.env.LINETEST_FFMPEG_PATH ?? null,
        }),
    },
  );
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
