import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, ipcMain, nativeImage } from 'electron';
import { VideoToolSchemas } from '@linetest/contracts';
import { exportWorkToMp4 } from '../../domains/export/media-exporter.js';
import {
  OffscreenFrameInspector,
  prepareOffscreenFrames,
  withRasterizer,
} from '../../domains/export/offscreen-renderer.js';
import { sha256 } from '../../infra/media/scene-files.js';
import {
  acceptCardRequest,
  callDirector,
  currentWork,
  withMediaWork,
} from '../fixtures/media-fixtures.js';
import type { WorkbenchHostController } from '../../workbench/workbench-controller.js';

const viewport = { aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 } as const;
const signal = new AbortController().signal;
const output = process.env.LINETEST_REPLICA_SHOTS;
const issuesCode = `
export function pointerPath(){return [{target:"ok",at:0,click:true}]}
export function renderFrame(){return {
 html:'<div data-lt-id="edge">出画</div><div data-lt-id="long">容器太窄，必须能提示</div><button data-lt-id="ok">确定</button><div data-lt-id="mask"></div><div hidden data-lt-id="hidden">隐藏</div>',
 css:'[data-lt-id="long"]{width:30px;overflow:hidden;white-space:nowrap}button,[data-lt-id="mask"]{position:absolute;top:500px;left:900px;width:120px;height:60px;background:blue}',
 camera:{target:"ok",zoom:2}
}}`;
const code = `
export function pointerPath(){
 return [{at:0,x:.3,y:.4},{at:2,x:.5,y:.45},{at:2.4,target:"publish"},{at:2.5,target:"publish",click:true}];
}
export function renderFrame({ui,timeSec,localFrame}){
 const offset=ui.scrollTo('tasks','publish',{at:1,duration:1,align:'center'});
 const rows=['选择素材','检查时长','整理音轨','生成字幕','校对文案','预览封面','检查清晰度','发布作品','整理原片','归档工程','查看记录'];
 return {
 html:'<main><aside>工作空间<p>我的作品</p><p>共享项目</p><p>回收站</p></aside><section data-lt-id="panel"><header>出片清单<span>青岛三日游</span></header><article data-lt-id="tasks"><div>'+rows.map((name,i)=>'<div class="row"><i>'+String(i+1).padStart(2,"0")+'</i>'+name+(i===7?'<button data-lt-id="publish">发布</button>':'<span>已就绪</span>')+'</div>').join('')+'</div></article><footer>共 11 个步骤</footer></section></main>',
 css:'*{box-sizing:border-box}main{height:100%;background:#dbe6f1;color:#18304b;font:24px system-ui}aside{padding:128px 44px;text-align:right;height:100%;width:320px;background:#162d49;color:white;font-weight:600}p{color:#c2d5ec;font:21px system-ui;margin-top:44px}section{position:absolute;left:520px;top:270px;width:960px;height:540px;background:white;border-radius:24px;box-shadow:0 22px 55px #33496122;overflow:hidden}header{height:108px;padding:36px 46px;font-weight:650;font-size:30px}span{float:right;color:#687e93;font:20px system-ui}article{height:360px}.row{height:72px;box-shadow:inset 0 1px #dbe6f1;padding:0 46px;line-height:72px}.row span{line-height:72px}i{font:20px monospace;color:#7393b4;margin-right:28px}button{float:right;margin:12px 0;width:120px;height:48px;border:0;border-radius:12px;background:#1867d5;color:white;font:22px system-ui}footer{height:72px;background:#f3f7fb;padding:22px 46px;font-size:20px}',
 camera:localFrame===0?{target:'panel',padding:.1}:localFrame===75?{target:'publish',zoom:2}:{target:'panel',zoom:1+timeSec*.05}
 }
}`;
async function propose(host: WorkbenchHostController, source: string) {
  return VideoToolSchemas.propose_custom_scene.output.parse(
    await callDirector(host, 'propose_custom_scene', {
      runtime: 'html',
      code: source,
      summary: '演示发布',
      fileName: 'publish.ts',
      label: '发布',
      takeId: 'first',
      durationTicks: 600000,
      clickSound: false,
    }),
  );
}
async function checkDiagnostics(host: WorkbenchHostController) {
  const { card, diagnostics } = await propose(host, issuesCode);
  assert.equal(card.status, 'pending');
  const result = VideoToolSchemas.preview.output.parse(
    await callDirector(host, 'preview', {
      mode: 'frames',
      aspectRatio: '16:9',
      frameIndices: [0],
      cardId: card.cardId,
    }),
  );
  assert('frames' in result);
  const issues = result.frames[0]?.issues;
  for (const [id, kind] of [
    ['ok', 'overlap'],
    ['edge', 'outside_safe_area'],
    ['long', 'text_truncated'],
  ] as const) {
    assert(
      diagnostics?.some(
        (d) => d.code === kind && d.message.includes(id) && d.message.includes('0 秒'),
      ),
      JSON.stringify(diagnostics),
    );
    assert(
      issues?.some((i) => i.kind === kind && i.elementIds.includes(id)),
      JSON.stringify(issues),
    );
  }
  await host.dispatch({ type: 'review_card', cardId: card.cardId, action: 'reject' });
  const missing = await propose(
    host,
    issuesCode.replace('target:"ok",zoom', 'target:"hidden",zoom'),
  );
  assert(
    missing.diagnostics?.some((d) => d.code === 'camera_target' && d.message.includes('hidden')),
  );
  await host.dispatch({ type: 'review_card', cardId: missing.card.cardId, action: 'reject' });
  const covered = await propose(
    host,
    code.replace(
      '</main>',
      '<div data-lt-id="cover" style="position:absolute;left:1280px;top:520px;width:180px;height:90px;background:red"></div></main>',
    ),
  );
  assert(
    covered.diagnostics?.some(
      (d) =>
        d.code === 'overlap' &&
        d.message.includes('publish') &&
        d.message.includes('cover') &&
        d.message.includes('2.5 秒'),
    ),
    JSON.stringify(covered.diagnostics),
  );
  await host.dispatch({ type: 'review_card', cardId: covered.card.cardId, action: 'reject' });
}

async function preview(
  host: WorkbenchHostController,
  mode: 'manual' | 'target' | 'failure' | 'mismatch' | 'accepted',
) {
  const win = new BrowserWindow({
    show: false,
    width: 1440,
    height: 900,
    webPreferences: {
      preload: join(process.cwd(), 'preload/index.cjs'),
      backgroundThrottling: false,
      sandbox: true,
    },
  });
  let requests = 0;
  ipcMain.handle('workbench:snapshot', () => host.getSnapshot());
  ipcMain.handle('workbench:custom-scene', async (_, request: unknown) => {
    if (typeof request === 'object') {
      requests++;
      if (mode === 'failure') return null;
      if (mode === 'mismatch') {
        const result = await host.readCustomScene(request);
        assert(result && typeof result === 'object');
        return { ...result, digest: '0'.repeat(64) };
      }
    }
    return host.readCustomScene(request);
  });
  try {
    await win.loadFile(join(process.cwd(), 'renderer/renderer/index.html'));
    const run = (js: string) => win.webContents.executeJavaScript(js);
    const current = 'document.querySelector("iframe[data-scene-canvas]")?.srcdoc';
    const fallback = mode === 'failure' || mode === 'mismatch';
    const transform = fallback ? 'translate(0px,0px) scale(1)' : 'scale(1.6)';
    let html = '';
    for (let i = 0; i < 140; i++) {
      html = (await run(current)) ?? '';
      if (html.includes(transform)) break;
      await delay(30);
    }
    assert(html.includes(transform), html.slice(-1200));
    if (fallback) {
      await run(`document.querySelector('[aria-label="排版检查"]').click()`);
      await delay(100);
      assert.match(
        await run(`document.querySelector('[aria-label="排版检查明细"]')?.textContent`),
        /界面测量不可用/,
      );
    }
    if (output && (mode === 'manual' || mode === 'target')) {
      const stats = await run(`new Promise(resolve=>{
        const start=performance.now(), seen=new Set();
        const sample=()=>{
          const doc=${current};
          if(doc)seen.add(doc.match(/scale[(]([.0-9]+)[)]"/)?.[1]);
          if(performance.now()-start<10100) requestAnimationFrame(sample);
          else resolve({frames:seen.size,elapsed:Math.round(performance.now()-start)});
        };
        document.querySelector('[data-transport=play]').click();
        requestAnimationFrame(sample);
      })`);
      console.info('1080p 播放', JSON.stringify(stats), '布局请求', requests);
    }
    assert.equal(requests, mode === 'manual' ? 0 : 1);
    return html.slice(html.indexOf('<svg'), html.lastIndexOf('</svg>') + 6);
  } finally {
    ipcMain.removeHandler('workbench:snapshot');
    ipcMain.removeHandler('workbench:custom-scene');
    win.destroy();
  }
}

async function run() {
  await withMediaWork(
    async (host, dir) => {
      await checkDiagnostics(host);
      if (output) {
        // 用相同标记跑一次手写镜头，确认工作台原有双缓冲播放表现。
        const manual = code
          .replace(/const offset=.*?;/, '')
          .replace(
            /camera:localFrame.*/,
            'camera:{x:1000/1920,y:.5,zoom:localFrame===0?1.6:1+timeSec*.05}',
          );
        const control = await propose(host, manual);
        const cardId = control.card.cardId;
        await host.dispatch({ type: 'review_card', cardId, action: 'preview' });
        await preview(host, 'manual');
        await host.dispatch({ type: 'review_card', cardId, action: 'reject' });
      }
      const { card } = await propose(host, code);
      await host.dispatch({ type: 'review_card', cardId: card.cardId, action: 'preview' });
      const staged = host['current']?.editor.previewCard(card.cardId);
      assert(staged);
      const stage = await prepareOffscreenFrames(staged.work, viewport, signal, {
        directory: dir,
        allowExternal: false,
        stagedSources: staged.stagedSources,
      });
      await preview(host, 'failure');
      await preview(host, 'mismatch');
      const previewHtml = await preview(host, 'target');
      await host.dispatch(acceptCardRequest(host, card.cardId));
      const acceptedHtml = await preview(host, 'accepted');
      const work = currentWork(host);
      const base = await prepareOffscreenFrames(work, viewport, signal, { directory: dir });
      if (output) mkdirSync(output, { recursive: true });
      await withRasterizer(viewport, signal, async (raster) => {
        const pixels = async (html: string, name?: string) => {
          const bytes = await raster.capture(html);
          if (output && name) writeFileSync(join(output, name + '.png'), bytes);
          return sha256(nativeImage.createFromBuffer(bytes).toBitmap());
        };
        const draw = async (frame: number) => base.at(frame, 'export', raster.callPage);
        const initial = await draw(0);
        const camera = (html: string) => html.match(/data-lt-camera="".*?transform:([^"]+)/)?.[1];
        assert.equal(camera(previewHtml), camera(initial.html));
        assert.equal(camera(acceptedHtml), camera(initial.html));
        assert.equal(camera(initial.html), 'translate(-640px,-324px) scale(1.6)');
        const expected = await pixels(previewHtml, 'camera-fit');
        assert.equal(await pixels(initial.html), expected);
        assert.equal(await pixels(acceptedHtml), expected);
        assert.equal(await pixels((await stage.at(0, 'inspect', raster.callPage)).html), expected);
        for (const [i, name] of [
          [1, 'camera-wide'],
          [30, 'scroll-start'],
          [45, 'scroll-middle'],
          [60, 'scroll-end'],
          [75, 'camera-click'],
        ] as const) {
          const frame = await draw(i);
          await pixels(frame.html, name);
          if (i === 45)
            assert(
              frame.html.includes('top:-180px!important'),
              frame.html.match(/top:-[.0-9]+px!important/)?.[0],
            );
          if (i === 75) {
            assert(frame.html.includes('top:-360px!important'));
            const offsets = await Promise.all(
              BrowserWindow.getAllWindows().map((w) =>
                w.webContents.executeJavaScript(`(()=>{
            const target=document.querySelector('#scene [data-lt-id=publish]')?.getBoundingClientRect();
            if(!target)return null;
            const pointer=document.querySelector('#scene [data-lt-pointer]').getBoundingClientRect();
            return [target.x+target.width/2-pointer.x,target.y+target.height/2-pointer.y,pointer.x,pointer.y];
          })()`),
              ),
            );
            assert.deepEqual(offsets.find(Boolean), [0, 0, 960, 540]);
          }
        }
        assert.equal(await pixels((await draw(0)).html), expected);
        console.info('1080p 抽帧', expected);
        const ffmpeg = process.env.LINETEST_FFMPEG_PATH;
        if (!ffmpeg) return;
        for (const web of [false, true]) {
          let hash = '',
            pipeline = '';
          await exportWorkToMp4(
            work,
            dir,
            { ...viewport, format: 'mp4', fps: work.fps },
            {
              outputPath: join(dir, 'exports', String(web) + '.mp4'),
              signal,
              clipWindow: { startFrame: 0, endFrame: 1 },
              ffmpegPath: web ? join(dir, 'missing') : ffmpeg,
              onTiming(r) {
                pipeline = r.pipeline;
              },
              rasterizer: () => ({
                ...raster,
                dispose() {},
                async capture(html) {
                  const png = await raster.capture(html);
                  hash = sha256(nativeImage.createFromBuffer(png).toBitmap());
                  return png;
                },
                async captureRaw(html, surfaces) {
                  assert(raster.captureRaw);
                  const raw = await raster.captureRaw(html, surfaces);
                  hash = sha256(Buffer.isBuffer(raw) ? raw : raw.bytes);
                  return raw;
                },
              }),
            },
          );
          assert.match(pipeline, web ? /^webcodecs$/ : /^ffmpeg-raw/);
          assert.equal(hash, expected);
          console.info(pipeline, hash);
        }
      });
    },
    { frames: new OffscreenFrameInspector() },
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
