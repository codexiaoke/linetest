import assert from 'node:assert/strict';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, ipcMain, nativeImage } from 'electron';
import { DesktopRequestSchema, VideoToolSchemas, type WorkDocument } from '@linetest/contracts';
import { evalFrame } from '@linetest/scene-runtime';
import { exportWorkToMp4 } from '../../domains/export/media-exporter.js';
import {
  OffscreenFrameInspector,
  prepareOffscreenFrames,
  withRasterizer,
  type FrameRasterizer,
} from '../../domains/export/offscreen-renderer.js';
import type { WorkbenchHostController } from '../../workbench/workbench-controller.js';
import {
  acceptCardRequest,
  applyFixture,
  voiceClip,
  callDirector,
  currentWork,
  withMediaWork,
} from '../fixtures/media-fixtures.js';

const view = { aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 } as const;
const signal = new AbortController().signal;
const scenario = process.env.LINETEST_LAYOUT_CASE;
const inspector = new OffscreenFrameInspector();

async function add(host: WorkbenchHostController, code: string, clipId?: string) {
  const takeId = clipId ? 'take' + currentWork(host).tracks[0]?.clips[0]?.takes.length : 'first';
  const { card, diagnostics } = VideoToolSchemas.write_scene.output.parse(
    await callDirector(host, 'write_scene', {
      runtime: 'html',
      code,
      summary: '演示保存',
      fileName: takeId + '.ts',
      label: takeId,
      takeId,
      ...(clipId ? { clipId } : { durationSec: 3 }),
      clickSound: false,
    }),
  );
  await host.dispatch(acceptCardRequest(host, card.cardId));
  return diagnostics ?? [];
}

function button(left: string, extra = '') {
  return `export function renderFrame(){return {
    html:'<button data-lt-id="save">保存</button>${extra}',
    css:'button{position:absolute;top:300px;left:${left};width:100px;height:60px;background:orange}',
    camera:{target:"save",zoom:2}
  }}`;
}
const list = `export function renderFrame({ui}){
  ui.scrollTo('list','save',{at:0.5,duration:1});
  return {
    html:'<main data-lt-id="list"><div><div style="height:420px">项目设置</div><button data-lt-id="save">保存</button><div style="height:160px"></div></div></main>',
    css:'main{width:640px;height:240px;margin:300px auto;background:white}button{width:160px;height:60px}',
    camera:{target:'list',padding:0.1}
  }
}`;

async function pointer(host: WorkbenchHostController, dir: string) {
  await add(
    host,
    `export function pointerPath(){
    return [{at:1,target:'add',click:true},{at:2,target:'next',ease:'linear'}]
  }
  export function renderFrame({timeSec}){
    return {
      pointerStyle:'touch',
      html:'<div data-lt-id="add" style="left:'+(timeSec>1?2200:200)+'px"></div>'+
        '<div data-lt-id="next" style="left:'+(400+400*timeSec)+'px"></div>',
      css:'div{position:absolute;top:400px;width:100px;height:60px;background:blue}'
    }
  }`,
  );
  inspector.clearHtmlLayouts();
  const frames = await prepareOffscreenFrames(currentWork(host), view, signal, { directory: dir });
  await withRasterizer(view, signal, async (raster) => {
    for (const [frameIndex, x] of [
      [75, 1250],
      [45, 650],
      [30, 250],
      [60, 1250],
      [45, 650],
    ] as const) {
      const shot = await frames.at(frameIndex, 'export', raster.callPage);
      await raster.capture(shot.html);
      const positions = await Promise.all(
        BrowserWindow.getAllWindows().map((w) =>
          w.webContents.executeJavaScript(`(()=>{
          const el=document.querySelector('#scene [data-lt-pointer]');
          if(!el)return null;
          const box=el.getBoundingClientRect();
          return [box.x+box.width/2,box.y+box.height/2];
        })()`),
        ),
      );
      assert.deepEqual(positions.find(Boolean), [x, 430], '触点位置错误，第' + frameIndex + '帧');
    }
  });
}

async function tiltedCamera(host: WorkbenchHostController, dir: string) {
  await add(
    host,
    `
    export function pointerPath(){return [{at:2,target:'save',click:true}]}
    export function renderFrame({timeSec,ui}){
      ui.scrollTo('list','save',{at:.5,duration:1});
      const transforms=['perspective(2400px) rotateX(8deg) scale(3)','rotate(3deg) scale(3)',
        'perspective(2400px) rotateY(-15deg)','rotateX(8deg) scale(1.05)','none'];
      return {
        html:'<main data-lt-id="list"><div><div style="height:420px"></div><div data-lt-id="save"><i></i>保存</div><div style="height:200px"></div></div></main><b>标题</b><b>正文</b>',
        css:'main{width:640px;height:240px;margin:300px auto}[data-lt-id=save]{position:relative;width:160px;height:60px}i{position:absolute;left:50%;top:50%}b{display:block;transform:'+transforms[Math.min(4,Math.floor(timeSec*2))]+'}',
        camera:timeSec<=2?{target:'save',zoom:3,tilt:{pitch:-3,yaw:-5,roll:-2}}:
          {x:.45,y:.4,zoom:1.75,tilt:{yaw:12,pitch:10}},
        highlights:[{target:'save',kind:'glow',from:1,to:3}]
      };
    }`,
  );
  const preview = VideoToolSchemas.preview_canvas.output.parse(
    await callDirector(host, 'preview_canvas', { aspectRatio: '16:9', atSec: [0, 0.5, 1, 1.5, 2] }),
  );
  assert('frames' in preview);
  const warnings = preview.frames.map((f) => f.issues.filter((i) => i.kind === 'blurry_3d_scale'));
  assert.deepEqual(
    warnings.map((items) => items.length),
    [1, 0, 0, 0, 0],
  );
  assert(warnings[0]?.[0]?.message.includes('camera.tilt'));
  const frames = await prepareOffscreenFrames(currentWork(host), view, signal, { directory: dir });
  await withRasterizer(view, signal, async (raster) => {
    for (const frameIndex of [75, 60]) {
      const shot = await frames.at(frameIndex, 'export', raster.callPage);
      await raster.capture(shot.html);
      const positions = await Promise.all(
        BrowserWindow.getAllWindows().map((w) =>
          w.webContents.executeJavaScript(`(()=>{
            const pointer=document.querySelector('#scene [data-lt-pointer]');
            if(!pointer)return null;
            // 透视后的外接矩形左上角并非光标尖端，只量原点与按钮中心的零尺寸标记。
            pointer.style.width=pointer.style.height='0px';
            const p=pointer.getBoundingClientRect();
            const t=document.querySelector('#scene [data-lt-id=save] i').getBoundingClientRect();
            return [p.x,p.y,t.x,t.y];
          })()`),
        ),
      );
      const point = positions.find(Boolean);
      assert(point && Math.hypot(point[0] - 960, point[1] - 540) < 0.1, JSON.stringify(positions));
      if (frameIndex === 60)
        assert(Math.hypot(point[2] - 960, point[3] - 540) < 0.1, JSON.stringify(point));
    }
  });
}

async function geometry(host: WorkbenchHostController, dir: string) {
  let code = list;
  if (scenario === 'anchor')
    code = button('anchor(--lt-menu right,100px)').replace(
      '<button',
      '<div data-lt-id="menu" style="position:absolute;left:700px;width:100px;height:50px"></div><button',
    );
  if (scenario === 'scale' || scenario === 'clip') {
    code = list
      .replace("target:'list',padding:0.1", "target:'save',zoom:2")
      .replace('margin:300px auto;', 'position:absolute;top:320px;left:400px;')
      .replace('420px', '720px')
      .replace('160px"></div>', '500px"></div>');
    if (scenario === 'clip')
      code = code
        .replace('<button', '<div style="overflow:hidden"><button')
        .replace('</button>', '</button></div>');
    else
      code = code.replace(
        'height:240px;',
        'height:400px;transform:scale(.5);transform-origin:0 0;',
      );
  }
  await add(host, code);
  const views =
    scenario === 'margin'
      ? [view, { aspectRatio: '9:16', widthPx: 1080, heightPx: 1920 } as const]
      : [view];
  for (const viewport of views) {
    const frames = await prepareOffscreenFrames(currentWork(host), viewport, signal, {
      directory: dir,
    });
    await withRasterizer(viewport, signal, async (raster) => {
      const frame = await frames.at(60, 'export', raster.callPage);
      assert(
        !frame.issues.some((i) => i.message.includes('镜头目标')),
        JSON.stringify(frame.issues),
      );
      await raster.capture(frame.html);
      const target = scenario === 'margin' ? 'list' : 'save';
      const boxes = await Promise.all(
        BrowserWindow.getAllWindows().map((w) =>
          w.webContents.executeJavaScript(`(()=>{
        const el=document.querySelector('#scene [data-lt-id="${target}"]');
        if(!el)return null;
        const box=el.getBoundingClientRect();
        const list=document.querySelector('#scene [data-lt-id=list]')?.getBoundingClientRect();
        return [box.x+box.width/2,box.y+box.height/2,!list || (box.top>=list.top && box.bottom<=list.bottom)];
      })()`),
        ),
      );
      assert.deepEqual(boxes.find(Boolean), [viewport.widthPx / 2, viewport.heightPx / 2, true]);
    });
  }
}

async function diagnostics(host: WorkbenchHostController) {
  if (scenario === 'cover') {
    const amounts = [];
    for (const style of [
      'background:transparent',
      'background:rgba(255,0,0,0)',
      'background:black;pointer-events:none',
      'background:red;opacity:0',
      'background:black;visibility:hidden',
    ]) {
      const code =
        button(
          '100px',
          '<div data-lt-id="mask" style="position:absolute;left:100px;top:300px;width:100px;height:60px;' +
            style +
            '"></div>',
        ) + 'export function pointerPath(){return [{at:0,target:"save"}]}';
      const items = await add(host, code, currentWork(host).tracks[0]?.clips[0]?.id);
      amounts.push(items.some((d) => d.code === 'overlap' && d.message.includes('mask')));
    }
    assert.deepEqual(amounts, [false, false, true, false, false]);
    return;
  }
  const code = `export function renderFrame(){return {
    html:'<div data-lt-id="normal">正常省略</div><div data-lt-id="bad">意外截字</div><div data-lt-id="short">高度不够</div>'+
      '<p class="stamp"><b>负责人</b></p><p class="slight">可见</p><p class="cut">真裁切</p><p class="large">大溢出</p>',
    css:'div{width:20px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:24px}[data-lt-id="bad"]{text-overflow:clip}[data-lt-id="short"]{height:5px}'+
      'p{height:18px;line-height:20px;font-size:12px}.stamp{height:6px;overflow:hidden}.cut{overflow:clip}.large{height:12px}'
  }}`;
  const issues = await add(host, code);
  assert(
    issues.some((d) => d.message.includes('bad')) &&
      issues.some((d) => d.message.includes('short')),
  );
  assert(!issues.some((d) => d.message.includes('normal')), JSON.stringify(issues));
  assert(issues.some((d) => /bad.*意外截字.*横向.*\d+px/u.test(d.message)));
  assert(issues.some((d) => /p\.stamp.*负责人.*纵向.*14px/u.test(d.message)));
  assert(!issues.some((d) => d.message.includes('slight')));
  assert(issues.some((d) => /cut.*真裁切.*2px/u.test(d.message)));
  assert(
    issues.some((d) => d.code === 'text_overflow' && /large.*大溢出.*8px.*可见/u.test(d.message)),
  );
  assert(!issues.some((d) => d.code === 'text_truncated' && d.message.includes('large')));
}

async function checkSubtitlePreview(host: WorkbenchHostController) {
  const clip = currentWork(host).tracks[0]?.clips[0];
  assert(clip);
  const response = await host.readCustomScene({
    clipId: clip.id,
    takeId: clip.activeTakeId,
    frameIndex: 30,
  });
  assert(response && typeof response !== 'string');
  assert(response.layout.textBoxes?.some((line) => line.selector === 'div.footer-note'));
  assert(!JSON.stringify(response.layout).includes('文档里的'));
  const preview = VideoToolSchemas.preview_canvas.output.parse(
    await callDirector(host, 'preview_canvas', {
      aspectRatio: '16:9',
      atSec: [29 / 30, 1],
    }),
  );
  assert('frames' in preview);
  const hits = preview.frames.map((frame) =>
    frame.issues.filter((i) => i.kind === 'text_occluded'),
  );
  assert.deepEqual(
    hits.map((items) => items.length),
    [0, 3],
  );
  assert(hits[1]?.some((i) => i.message.includes('文档里的「实体」&关系')));
}

/** 复用截字场景的真实测量通道，验证隐藏、空白和 SVG 节点不会把后续诊断指向别的文案。 */
async function subtitleDiagnostics(host: WorkbenchHostController, dir: string) {
  const clip = currentWork(host).tracks[0]?.clips[0];
  assert(clip);
  applyFixture(host, {
    type: 'add_clip',
    trackId: 'voice',
    clip: voiceClip('speech', '这里是一段需要避让的旁白字幕', 60_000),
  });
  const markup = `<pre hidden>
<span>跳过首个换行</span></pre><textarea hidden>甲<span>乙</span>丙</textarea>
    <svg width="300" height="45" title="2 > 1"><title>图题</title><path d="M0 0"/>
    <text x="0" y="30">矢量<tspan>标记</tspan></text></svg>
    <table><tr><td>单元格</td></tr><div class="cut">表格外的截字</div></table>
    <div class="cut"><span><span title="x > y">截字&lt;&gt;&amp;</span></span></div>
    <div class="footer-note" title="a > b">文档里的<!-- 合并 -->「实体」&amp;关系</div>
    <div class="hidden"><span>隐藏脚注</span></div><div class="clear">透明脚注</div>
    <div class="above">安全脚注</div><div class="left">左</div>`;
  const code = `export function renderFrame({width,height}) {
    const top = width > height ? 974 : 1484;
    const baseLeft = width > height ? '35%' : '26%';
    const svgLeft = width > height ? '54%' : '58%';
    return {html:${JSON.stringify(markup)},css:
      'div,svg{position:absolute;left:'+baseLeft+';font:22px/30px sans-serif;top:'+top+'px}'+
      'svg{left:'+svgLeft+'}.cut{top:100px;height:5px;overflow:hidden}.hidden{opacity:0}'+
      '.clear{color:transparent}.above{top:220px}.left{left:0;width:100%}'};
  }`;
  const issues = await add(host, code, clip.id);
  assert(
    issues.some((d) => d.code === 'text_truncated' && /div\.cut.*截字<>&/u.test(d.message)),
    JSON.stringify(issues),
  );
  assert(
    issues.some((d) => d.code === 'text_truncated' && d.message.includes('表格外的截字')),
    JSON.stringify(issues),
  );
  const hits = issues.filter((d) => d.code === 'text_occluded');
  assert.equal(hits.length, 6, JSON.stringify(hits));
  for (const time of ['1.5', '2.967']) {
    const at = hits.filter((d) => d.message.includes('片段 ' + time + ' 秒'));
    assert(
      at.some((d) =>
        /div\.footer-note.*“文档里的「实体」&关系”.*与底部字幕区重叠 \d+px.*上移/u.test(d.message),
      ),
    );
    assert(at.some((d) => /「text」.*“矢量”/u.test(d.message)));
    assert(at.some((d) => /「tspan」.*“标记”/u.test(d.message)));
  }
  await checkSubtitlePreview(host);
  for (const viewport of [view, { aspectRatio: '9:16', widthPx: 1080, heightPx: 1920 } as const]) {
    inspector.clearHtmlLayouts();
    const frames = await prepareOffscreenFrames(currentWork(host), viewport, signal, {
      directory: dir,
    });
    await withRasterizer(viewport, signal, async (raster) => {
      const before = await frames.at(29, 'inspect', raster.callPage);
      assert(!before.issues.some((i) => i.kind === 'text_occluded'));
      const frame = await frames.at(30, 'export', raster.callPage);
      const overlaps = frame.issues.filter((i) => i.kind === 'text_occluded');
      assert.equal(overlaps.length, 3, JSON.stringify(frame.issues));
      assert(overlaps.some((i) => i.message.includes('文档里的「实体」&关系')));
    });
  }
}

async function cardOverlapDiagnostics(host: WorkbenchHostController) {
  const clip = currentWork(host).tracks[0]?.clips[0];
  assert(clip);
  const build = (finalLeft: number) => `export function renderFrame() {
    return {
      html: '<svg class="edges" width="1920" height="1080"><line x1="200" y1="400" x2="900" y2="400" stroke="#c33" stroke-width="4"/></svg>' +
        '<div class="node budget"><span class="name">预算超支</span></div>' +
        '<div class="node final"><span>陈总监</span></div>' +
        '<div class="strike-box"><span class="strike-text">只找最像</span><span class="strike-bar"></span><span class="hl"></span></div>',
      css: '.edges{position:absolute;inset:0;pointer-events:none}' +
        '.node{position:absolute;top:400px;width:240px;height:110px;background:#fff;color:#111;font:28px/36px sans-serif;padding:24px}' +
        '.budget{left:600px}.final{left:${finalLeft}px}' +
        '.strike-box{position:absolute;left:200px;top:200px;font:32px/40px sans-serif;color:#111}' +
        '.strike-bar{position:absolute;left:0;top:18px;width:140px;height:4px;background:#f4c542}' +
        '.hl{position:absolute;left:0;top:4px;width:140px;height:32px;background:rgba(244,197,66,0.3)}'
    };
  }`;
  const overlapped = await add(host, build(640), clip.id);
  const hits = overlapped.filter((d) => d.code === 'text_occluded');
  assert(
    hits.some((d) => /span\.name.*“预算超支”.*被「div\.node\.final」遮挡/u.test(d.message)),
    JSON.stringify(overlapped),
  );
  assert(
    !hits.some((d) => d.message.includes('只找最像')),
    '细删除线、低透明度荧光层和 SVG 连线层不应误报遮挡：' + JSON.stringify(hits),
  );
  const separated = await add(host, build(920), clip.id);
  assert.equal(
    separated.filter((d) => d.code === 'text_occluded').length,
    0,
    JSON.stringify(separated),
  );
}

async function random(host: WorkbenchHostController, dir: string) {
  const diagnostics = await add(
    host,
    button(
      '240px',
      '<b style="position:absolute;top:320px;left:180px;transform:perspective(800px) rotateY(-8deg)">固定位置</b>',
    ),
  );
  const frames = await prepareOffscreenFrames(currentWork(host), view, signal, { directory: dir });
  const pixels: Buffer[] = [];
  for (const i of [0, 35, 0, 0]) {
    inspector.clearHtmlLayouts();
    // 重新创建离屏页，同时绕开上一张静帧的位图缓存。
    await withRasterizer(view, signal, async (raster) => {
      const frame = await frames.at(i, 'export', raster.callPage);
      const png = await raster.capture(frame.html);
      pixels.push(nativeImage.createFromBuffer(png).toBitmap());
    });
  }
  assert(
    pixels.every((bytes) => pixels[0]?.equals(bytes)),
    '冷缓存位图不一致',
  );
  assert(diagnostics.length === 0);
}

async function reuse(work: WorkDocument, dir: string) {
  const ffmpeg = process.env.LINETEST_FFMPEG_PATH;
  assert(ffmpeg);
  const frames = await prepareOffscreenFrames(work, view, signal, { directory: dir });
  await withRasterizer(view, signal, async (raster) => {
    for (const i of [0, 3]) {
      const frame = await frames.at(i, 'inspect', raster.callPage);
      assert(
        frame.issues.some(
          (d) => d.message.includes('edge') && d.message.includes(i === 0 ? '0 秒' : '0.1 秒'),
        ),
      );
    }
  });
  const counts: number[][] = [];
  for (const web of [false, true]) {
    await exportWorkToMp4(
      work,
      dir,
      { ...view, format: 'mp4', fps: work.fps },
      {
        outputPath: join(dir, 'exports', String(web) + '.mp4'),
        signal,
        clipWindow: { startFrame: 0, endFrame: 4 },
        ffmpegPath: web ? join(dir, 'missing') : ffmpeg,
        onTiming(r) {
          assert.match(r.pipeline, web ? /^webcodecs$/ : /^ffmpeg-raw/);
          counts.push([r.renderedFrames, r.reusedFrames]);
        },
      },
    );
  }
  assert.deepEqual(counts, [
    [1, 3],
    [1, 3],
  ]);
}

async function cancel(host: WorkbenchHostController, dir: string) {
  const work = currentWork(host);
  inspector.clearHtmlLayouts();
  const owner = new AbortController();
  const inspect = await prepareOffscreenFrames(work, view, owner.signal, { directory: dir });
  const exporting = await prepareOffscreenFrames(work, view, signal, { directory: dir });
  await withRasterizer(view, signal, async (raster) => {
    const page = raster.callPage;
    assert(page);
    let started = false;
    const delayed: FrameRasterizer['callPage'] = async () => {
      started = true;
      return new Promise<never>((_, reject) =>
        owner.signal.addEventListener('abort', () => reject(owner.signal.reason), { once: true }),
      );
    };
    const first = inspect.at(0, 'inspect', delayed);
    assert(started);
    const second = exporting.at(0, 'export', page);
    const payload = exporting.prepared.clips[0]?.payload;
    assert(payload?.kind === 'custom_scene');
    const source = await host.readCustomScene(payload.path);
    const probe = evalFrame(exporting.prepared, 0, view, {}, { [payload.path]: source }).layers[0]
      ?.htmlProbe;
    assert(probe);
    const preview = inspector.measureHtml(source, view, probe, signal);
    owner.abort(new Error('取消抽帧'));
    await assert.rejects(first, /取消抽帧/);
    const [result, layout] = await Promise.all([second, preview]);
    assert.equal(layout?.nodes.find((n) => n.id === 'save')?.x, 100);
    assert(result.html.includes('translate(660px,-120px)'));
    assert((await raster.capture(result.html)).length > 0);
  });
}

async function compare(host: WorkbenchHostController, dir: string) {
  const clip = currentWork(host).tracks[0]?.clips[0];
  assert(clip);
  await add(host, button('1100px'), clip.id);
  const win = new BrowserWindow({
    show: false,
    width: 1440,
    height: 900,
    webPreferences: {
      preload: join(process.cwd(), 'preload/index.cjs'),
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  ipcMain.handle('workbench:snapshot', () => host.getSnapshot());
  ipcMain.handle('workbench:dispatch', (_, raw: unknown) =>
    host.dispatch(DesktopRequestSchema.parse(raw)),
  );
  ipcMain.handle('workbench:custom-scene', (_, raw: unknown) => host.readCustomScene(raw));
  const stop = host.subscribe((snapshot) => win.webContents.send('workbench:changed', snapshot));
  const run = (js: string) => win.webContents.executeJavaScript(js);
  const toggle = 'document.querySelector(\'[aria-label="A/B 对比"]\')';
  const frames =
    '[...document.querySelectorAll("iframe[data-scene-canvas]")].map(f=>f.srcdoc.match(/data-lt-camera="".*?transform:([^"]+)/)?.[1]).filter(Boolean)';
  async function waitFor(js: string) {
    for (let i = 0; i < 120; i++) {
      if (await run('Boolean(' + js + ')')) return;
      await delay(25);
    }
    throw new Error(js + ' 未就绪 ' + JSON.stringify(await run(frames)));
  }
  const left = 'translate(660px,-120px) scale(2)';
  const right = 'translate(-1340px,-120px) scale(2)';
  try {
    await win.loadFile(join(process.cwd(), 'renderer/renderer/index.html'));
    await waitFor(frames + '.includes(' + JSON.stringify(right) + ')');
    await run('document.querySelector("[data-clip-id]").click()');
    await waitFor(toggle);
    await run(toggle + '.click()');
    await waitFor(frames + '.length===2');
    const sides = await run(frames);
    await run(
      '[...document.querySelectorAll("button")].find(b=>b.textContent==="采用候选").click()',
    );

    for (let i = 0; i < 100 && currentWork(host).tracks[0]?.clips[0]?.activeTakeId !== 'first'; i++)
      await delay(20);
    assert.equal(currentWork(host).tracks[0]?.clips[0]?.activeTakeId, 'first');
    await run(toggle + '.click()');
    // 对比窗先卸载，已采用的主画面还要等待异步布局和后台文档提交。
    await waitFor(frames + '.length===1 && ' + frames + '[0]===' + JSON.stringify(left));
    const exported = await prepareOffscreenFrames(currentWork(host), view, signal, {
      directory: dir,
    });
    await withRasterizer(view, signal, async (raster) => {
      const frame = await exported.at(0, 'export', raster.callPage);
      assert(frame.html.includes(left));
    });
    assert.deepEqual([sides, await run(frames)], [[right, left], [left]]);
  } finally {
    stop();
    for (const name of ['snapshot', 'dispatch', 'custom-scene'])
      ipcMain.removeHandler('workbench:' + name);
    win.destroy();
  }
}

app.setPath('userData', process.cwd());
app.on('window-all-closed', () => {});
app
  .whenReady()
  .then(() =>
    withMediaWork(
      async (host, dir) => {
        if (scenario === 'tilt') return tiltedCamera(host, dir);
        if (scenario === 'pointer') return pointer(host, dir);
        if (scenario === 'cover') return diagnostics(host);
        if (scenario === 'ellipsis') {
          await diagnostics(host);
          await subtitleDiagnostics(host, dir);
          return cardOverlapDiagnostics(host);
        }
        if (scenario === 'random') return random(host, dir);
        if (scenario === 'compare' || scenario === 'cancel' || scenario === 'reuse') {
          await add(
            host,
            button('100px', '<b data-lt-id="edge" style="position:absolute;left:1800px">出画</b>'),
          );
          if (scenario === 'compare') return compare(host, dir);
          if (scenario === 'cancel') return cancel(host, dir);
          return reuse(currentWork(host), dir);
        }
        return geometry(host, dir);
      },
      { frames: inspector },
    ),
  )
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
