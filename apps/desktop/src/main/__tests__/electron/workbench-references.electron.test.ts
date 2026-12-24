import { execFile } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { it } from 'vitest';
import { fixture } from '../../../renderer/shared/testing/fixture.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
const appFile = (name: string) =>
  fileURLToPath(new URL('../../../../out/' + name, import.meta.url));

it.skipIf(!electron)(
  '工作台只附加框选区域，发送后移除选框和待发标签，下一条不重复引用时间轴选区',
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
      async function send(text){
        await run(text=>{
          const input=document.querySelector('[role="textbox"][aria-label="智能体指令"]');
          input.textContent=text;
          input.dispatchEvent(new Event('input',{bubbles:true}));
        },text);
        await click('[aria-label="发送"]');
      }
      await click('[aria-label="框选提问"]');
      await wait(()=>!!document.querySelector('[aria-label="拖动画面框选提问"]'));
      const point=await run(()=>{
        const box=document.querySelector('[aria-label="拖动画面框选提问"]').getBoundingClientRect();
        return {x:Math.round(box.x)+25,y:Math.round(box.y)+25,width:box.width,height:box.height};
      });
      for(const [type,offset] of [['mouseDown',0],['mouseMove',65],['mouseUp',65]]){
        win.webContents.sendInputEvent({type,button:'left',clickCount:1,x:point.x+offset,y:point.y+offset});
        await delay(50);
      }
      await wait(()=>!!document.querySelector('[aria-label="移除画布上下文"]'));
      await wait(()=>document.querySelector('img[alt="画布选区截图"]')?.naturalWidth>0);
      const thumb=await run(()=>{
        const img=document.querySelector('img[alt="画布选区截图"]');
        return {width:img.naturalWidth,height:img.naturalHeight,src:img.src};
      });
      ok(Math.abs(thumb.width-65*1920/point.width)<2,'选区截图宽度不符：'+thumb.width);
      ok(Math.abs(thumb.height-65*1080/point.height)<2,'选区截图高度不符：'+thumb.height);
      const outline=await run(()=>document.querySelector('[aria-label="待发送画布选区"]')?.getBoundingClientRect().toJSON());
      ok(outline && Math.abs(outline.x-point.x)<1 && Math.abs(outline.y-point.y)<1);
      ok(Math.abs(outline.width-65)<1 && Math.abs(outline.height-65)<1);
      ok(await run(()=>document.body.innerText.includes('画布局部 · F0')));
      await click('[aria-label="下一帧"]');
      await wait(()=>!document.querySelector('[aria-label="待发送画布选区"]'));
      await click('[aria-label="上一帧"]');
      await wait(()=>!!document.querySelector('[aria-label="待发送画布选区"]'));
      ok(await run(()=>!document.querySelector('[aria-label^="风格："]')));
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
      await click('[aria-controls="resource-drawer"][aria-label="审校，1 条批注待处理"]');
      await click('[aria-label="交给导演 批注 留白"]');
      await click('[aria-label="交给导演 批注 留白"]');
      await count(2);
      equal(await run(()=>document.activeElement.getAttribute('aria-label')),'智能体指令');
      await click('[aria-label="移除引用 批注：留白"]');
      await count(1);
      await click('[aria-label="交给导演 批注 留白"]');
      await count(2);
      ok(await run(()=>!!document.querySelector('[aria-label="移除画布上下文"]')));
      await send('按批注修改');
      await count(0);
      equal(sent.length,1);
      equal(sent[0].text,'按批注修改');
      const {region,image}=sent[0].selection;
      ok(Math.abs(region.width*point.width-65)<1 && Math.abs(region.height*point.height-65)<1);
      ok('data:image/png;base64,'+image.data===thumb.src);
      deepStrictEqual(sent[0].references,[{kind:'annotation',label:'批注：留白',annotationId:'note'},{kind:'clip',label:'说明卡',clipId:'intro'}]);
      await wait(()=>!document.querySelector('[aria-label="移除画布上下文"]'));
      ok(await run(()=>!document.querySelector('[aria-label="待发送画布选区"]')));
      ok(await run(()=>!!document.querySelector('[data-clip-id="intro"][aria-pressed="true"]')));
      await click('[data-clip-id="intro"]',true);
      const ruler=await run(()=>{
        const box=document.querySelector('[data-timeline-ruler]').getBoundingClientRect();
        return {x:Math.round(box.x+box.width*0.2),y:Math.round(box.y+box.height/2),dx:Math.round(box.width*0.3)};
      });
      for(const [type,offset] of [['mouseDown',0],['mouseMove',ruler.dx],['mouseUp',ruler.dx]]){
        win.webContents.sendInputEvent({type,button:'left',modifiers:type==='mouseUp'?[]:['leftButtonDown'],clickCount:1,x:ruler.x+offset,y:ruler.y});
      }
      await count(1);
      await send('修改一下这里');
      equal(sent[1].references[0].kind,'range');
      equal(sent[1].references[0].label,'2.0–5.0 秒');
      await count(0);
      await send('继续');
      deepStrictEqual(sent[2],{type:'send_prompt',text:'继续'});
      await click('[data-clip-id="intro"]');
      await count(1);
      ok(await run(()=>!!document.querySelector('[aria-label="移除引用 说明卡"]')));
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
