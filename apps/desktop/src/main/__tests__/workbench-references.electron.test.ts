import { execFile } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { it } from 'vitest';
import { fixture } from '../../renderer/shared/testing/fixture.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
const appFile = (name: string) => fileURLToPath(new URL('../../../out/' + name, import.meta.url));

it.skipIf(!electron)(
  '工作台在真实 DOM 中同步多选、增删引用，画布选区保留到发送成功',
  async () => {
    if (!electron) return;
    const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'lt-ref-'));
    try {
      const base = fixture('base');
      const { view } = base;
      if (view.status === 'empty') throw Error('缺少测试作品');
      const track = view.work.tracks[0],
        clip = track?.clips[0],
        timing = view.timeline.clips[0];
      if (!track || !clip || !timing) throw Error('缺少测试片段');
      const range = { startTick: 240000, endTick: 480000 };
      const snapshot = {
        ...base,
        session: { ...base.session, messages: [] },
        view: {
          ...view,
          work: {
            ...view.work,
            annotations: [{ id: 'note', status: 'open', text: '留白', atTick: 0 }],
            tracks: [
              { ...track, clips: [clip, { ...clip, id: 'next', title: '收尾', range }] },
              ...view.work.tracks.slice(1),
            ],
          },
          timeline: {
            ...view.timeline,
            clips: [timing, { ...timing, clipId: 'next', range, startFrame: 96, endFrame: 192 }],
          },
        },
      };
      const script = join(root, 'test.cjs');
      writeFileSync(
        script,
        `
    const {app,BrowserWindow,ipcMain}=require('electron');
    const {setTimeout:delay}=require('node:timers/promises');
    const {equal,deepStrictEqual,ok}=require('node:assert/strict');
    app.setPath('userData',__dirname);
    const sent=[];
    ipcMain.handle('workbench:snapshot',()=> (${JSON.stringify(snapshot)}));
    ipcMain.handle('workbench:dispatch',(_,req)=>{if(req.type==='send_prompt')sent.push(req)});
    app.whenReady().then(async()=>{
      const win=new BrowserWindow({width:1350,height:800,show:false,webPreferences:{
        preload:${JSON.stringify(appFile('preload/index.cjs'))},backgroundThrottling:false,sandbox:true,contextIsolation:true
      }});
      await win.loadFile(${JSON.stringify(appFile('renderer/renderer/index.html'))});
      const run=(fn,...args)=>win.webContents.executeJavaScript('('+String(fn)+')(...'+JSON.stringify(args)+')');
      async function wait(fn,...args){
        for(let i=0;i<200;i++){if(await run(fn,...args))return;await delay(25)}
        throw Error('等待超时 '+fn+' '+args);
      }
      async function click(selector,ctrlKey=false){
        await wait(s=>document.querySelector(s)?.disabled===false,selector);
        await run((s,ctrlKey)=>document.querySelector(s).dispatchEvent(new MouseEvent('click',{bubbles:true,ctrlKey})),selector,ctrlKey);
        await delay(30);
      }
      const count=n=>wait(n=>document.querySelectorAll('[aria-label^="移除引用 "]').length===n,n);
      await click('[aria-label="框选提问"]');
      await wait(()=>!!document.querySelector('[aria-label="拖动画面框选提问"]'));
      const point=await run(()=>{
        const box=document.querySelector('[aria-label="拖动画面框选提问"]').getBoundingClientRect();
        return {x:Math.round(box.x)+25,y:Math.round(box.y)+25};
      });
      for(const [type,offset] of [['mouseDown',0],['mouseMove',65],['mouseUp',65]]){
        win.webContents.sendInputEvent({type,button:'left',clickCount:1,x:point.x+offset,y:point.y+offset});
        await delay(50);
      }
      await wait(()=>!!document.querySelector('[aria-label="移除画布上下文"]'));
      // 已有片段时也可切换风格，选回自动只清除风格，保留画布选区。
      await click('[aria-label="风格：自动"]');
      await run(()=>document.querySelector('[role="option"][data-value="9:16 竖屏短视频"]').click());
      await click('[aria-label="风格：9:16 竖屏短视频"]');
      equal(await run(()=>document.querySelector('[role="option"][aria-selected="true"]').dataset.value),'9:16 竖屏短视频');
      await run(()=>document.querySelector('[role="option"][data-value=""]').click());
      await wait(()=>!!document.querySelector('[aria-label="风格：自动"]'));
      ok(await run(()=>!!document.querySelector('[aria-label="移除画布上下文"]')));
      await click('[data-clip-id="intro"]');
      await count(1);
      await click('[data-clip-id="next"]',true);
      await count(2);
      equal(await run(()=>document.querySelectorAll('[aria-label="待发送引用"] [data-selected]').length),2);
      await run(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})));
      await count(0);
      await click('[data-clip-id="intro"]');
      await click('[aria-label="移除引用 说明卡"]');
      await count(0);
      await click('[data-clip-id="intro"]',true);
      await click('[data-clip-id="intro"]');
      await count(1);
      await click('[aria-controls="resource-drawer"][aria-label^="批注，"]');
      await click('[aria-label="交给导演 批注 留白"]');
      await click('[aria-label="交给导演 批注 留白"]');
      await count(2);
      equal(await run(()=>document.activeElement.getAttribute('aria-label')),'智能体指令');
      await click('[aria-label="移除引用 批注：留白"]');
      await count(1);
      await click('[aria-label="交给导演 批注 留白"]');
      await run(()=>{
        const input=document.querySelector('textarea[aria-label="智能体指令"]');
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'按批注修改');
        input.dispatchEvent(new Event('input',{bubbles:true}));
      });
      await click('[aria-label="发送"]');
      await count(1);
      equal(sent.length,1);
      equal(sent[0].text,'按批注修改');
      ok(sent[0].selection.region);
      deepStrictEqual(sent[0].references,[{kind:'annotation',label:'批注：留白',annotationId:'note'},{kind:'clip',label:'说明卡',clipId:'intro'}]);
      await wait(()=>!document.querySelector('[aria-label="移除画布上下文"]')&&!!document.querySelector('[aria-label="移除引用 说明卡"]'));
      await click('[data-clip-id="intro"]',true);
      await count(0);
      app.exit(0);
    }).catch(e=>{console.error(e);app.exit(1)});
  `,
      );
      const env: NodeJS.ProcessEnv = { ...process.env, HOME: root, LINETEST_CONFIG_DIR: root };
      delete env.ELECTRON_RUN_AS_NODE;
      await promisify(execFile)(electron, [script], { env, timeout: 25000, killSignal: 'SIGKILL' });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  30000,
);
