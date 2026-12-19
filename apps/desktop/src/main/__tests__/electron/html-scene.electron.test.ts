import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ClipSchema } from '@linetest/contracts';
import { it } from 'vitest';
import { fixture } from '../../../renderer/shared/testing/fixture.js';
import { loadCompiledCustomScene } from '../../infra/media/custom-scene-compiler.js';
import { prepareOffscreenFrames } from '../../domains/export/offscreen-renderer.js';
import { captureSurface } from '../../domains/export/rasterizer/pixel-viewport.js';
import { coreDomain } from '../../infra/ports.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
const appFile = (name: string) =>
  fileURLToPath(new URL('../../../../out/' + name, import.meta.url));

it.skipIf(!electron)(
  '真实工作台和离屏页显示点击与三倍推近，乱序重绘不残留旧帧样式',
  async () => {
    if (!electron) return;
    const root = mkdtempSync(join(tmpdir(), 'lt-html-render-'));
    try {
      const work = coreDomain.create('点击保存', '16:9');
      const path = 'scenes/demo.ts';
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
      const base = fixture('base');
      const snapshot = {
        ...base,
        session: { ...base.session, messages: [] },
        view: {
          status: 'base',
          workDirectory: root,
          work,
          timeline: coreDomain.resolve(work),
        },
      };
      const frames = await prepareOffscreenFrames(
        work,
        { aspectRatio: '16:9', widthPx: 640, heightPx: 360 },
        new AbortController().signal,
        { directory: root },
      );
      const initial = await frames.at(0, 'export');
      const pressed = await frames.at(2, 'export');
      const script = join(root, 'render.cjs');
      writeFileSync(
        script,
        `
      const {app,BrowserWindow,ipcMain}=require('electron');
      const {setTimeout:delay}=require('node:timers/promises');
      const {equal,ok}=require('node:assert/strict');
      app.setPath('userData',__dirname);
      const snapshot=${JSON.stringify(snapshot)};
      const original=${JSON.stringify(loadCompiledCustomScene(root, path, 'html'))};
      let source=original;
      ipcMain.handle('workbench:snapshot',()=>snapshot);
      ipcMain.handle('workbench:custom-scene',(_,path)=>path.includes('.staging/')?source:original);
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({show:false,width:1360,height:800,webPreferences:{
          preload:${JSON.stringify(appFile('preload/index.cjs'))},sandbox:true,backgroundThrottling:false
        }});
        await win.loadFile(${JSON.stringify(appFile('renderer/renderer/index.html'))});
        const run=js=>win.webContents.executeJavaScript(js);
        async function waitForText(text) {
          for(let i=0;i<150;i++){
            const html=await run('document.querySelector("iframe[data-scene-canvas]")?.srcdoc');
            if(html?.includes(text) && html.includes('data-lt-pointer')) return;
            await delay(30);
          }
          throw Error('工作台未显示'+text);
        }
        await waitForText('保存');
        await run('document.querySelector("[aria-label=下一帧]").click()');
        await waitForText('已按下');
        // 拒绝后再提同名文件，两张卡的暂存路径相同，试看必须换用新源码。
        const view=structuredClone(snapshot.view);
        view.work.tracks[0].clips[0].takes[0].payload.path='scenes/.staging/demo.ts';
        for(const id of ['first','second']){
          const label=id==='first'?'第一版':'第二版';
          source=original.replace('原稿',label);
          win.webContents.send('workbench:changed',{...snapshot,view:{...view,status:'preview',cardId:id}});
          await waitForText(label);
          win.webContents.send('workbench:changed',snapshot);
          await waitForText('原稿');
        }
        const off=new BrowserWindow({show:false,frame:false,width:640,height:360,useContentSize:true,
          webPreferences:{sandbox:true,offscreen:true,backgroundThrottling:false}});
        await off.loadFile(${JSON.stringify(appFile('renderer/offscreen/index.html'))});
        if(process.platform==='win32'){
          off.setContentSize(644,364);
          off.webContents.enableDeviceEmulation({
            screenPosition:'desktop',screenSize:{width:640,height:360},
            viewPosition:{x:0,y:0},viewSize:{width:640,height:360},deviceScaleFactor:1,scale:1
          });
        }
        const captureSurface=(${captureSurface.toString()});
        const draw=async(html,zoom)=>{
          const result=await off.webContents.executeJavaScript('('+String(async html=>{
            const page=window.__linetestOffscreen;
            if(await page.prepareSceneFrame(html,640,360,[])) page.commitPreparedScene();
            await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
            const target=document.querySelector('[data-lt-id=save]');
            const rect=target.getBoundingClientRect();
            const pointer=document.querySelector('[data-lt-pointer]').getBoundingClientRect();
            return [rect.width,pointer.left,pointer.top,getComputedStyle(target).willChange,!!document.querySelector('[data-lt-ripple]')];
          })+')('+JSON.stringify(html)+')');
          equal(result[0],128*zoom);
          // 画布应保留作者指定的合成提示，乱序重绘仍需像素一致。
          equal(result[3],'transform');
          if(zoom===3) {
            equal(result[1],320);
            equal(result[2],180);
            ok(result[4]);
          }
          return (await captureSurface(off)).toPNG();
        };
        const initial=${JSON.stringify(initial.html)}, pressed=${JSON.stringify(pressed.html)};
        const a=await draw(pressed,3), b=await draw(initial,1);
        ok(!a.equals(b));
        ok(a.equals(await draw(pressed,3)));
        app.exit(0);
      }).catch(error=>{console.error(error);app.exit(1)});
    `,
      );
      const env: NodeJS.ProcessEnv = { ...process.env, HOME: root, LINETEST_CONFIG_DIR: root };
      delete env.ELECTRON_RUN_AS_NODE;
      await promisify(execFile)(electron, [script], {
        env,
        timeout: 25_000,
        killSignal: 'SIGKILL',
      });
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
  30_000,
);
