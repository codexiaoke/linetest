import assert from 'node:assert/strict';
import { join } from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';
import { WorkbenchSnapshotSchema } from '@linetest/contracts';
import { fixture } from '../../../renderer/shared/testing/fixture.js';
import { tone } from '../fixtures/media-fixtures.js';

app.setPath('userData', process.cwd());

/** 只使用临时作品快照和合成音频，省去媒体分析对布局测量时序的影响。 */
function snapshot(theme: 'light' | 'dark') {
  const base = fixture('base', theme);
  const { view } = base;
  assert(view.status === 'base');
  const first = view.work.tracks[0]?.clips[0];
  assert(first);
  const shots = [0, 1, 2].map((i) => ({
    ...first,
    id: 's' + i,
    locks: { locked: false, elementIds: [] },
    range: { startTick: i * 180000, endTick: (i + 1) * 180000 },
    takes: first.takes.slice(0, 1),
  }));
  const music = {
    ...first,
    id: 'music',
    title: '音乐',
    locks: { locked: false, elementIds: [] },
    range: { startTick: 0, endTick: 1800000 },
    activeTakeId: 'sound',
    takes: [
      {
        id: 'sound',
        label: '音乐',
        payload: {
          kind: 'media',
          stream: 'audio',
          assetId: 'wav',
          playback: { mode: 'play', speed: 1, reverse: false, loop: true },
        },
      },
    ],
  };
  const tracks = view.work.tracks.map((t) => ({
    ...t,
    clips: t.kind === 'main' ? shots : t.kind === 'audio' ? [music] : [],
  }));
  const clips = tracks.flatMap((t) =>
    t.clips.map((c) => ({
      clipId: c.id,
      trackId: t.id,
      range: c.range,
      startFrame: c.range.startTick / 2500,
      endFrame: c.range.endTick / 2500,
    })),
  );
  const assets = ['video', 'wav'].map((id, i) => ({
    id,
    kind: i ? 'audio' : 'video',
    sha256: String(i).repeat(64),
    licenseStatus: 'owned',
    location: { kind: 'archived', path: i ? 'assets/music.wav' : 'assets/海边.mp4' },
    durationTicks: (i ? 16 : 3723) * 60000,
  }));
  const transitions = [
    { id: 'seam', fromClipId: 's0', toClipId: 's1', kind: 'light_leak', durationTicks: 18000 },
  ];
  const configOptions = [
    ['model', '6.3 Astra'],
    ['reasoning_effort', 'Xhigh'],
  ].map(([id, label]) => ({
    kind: 'session_config',
    id,
    label: id,
    value: 'active',
    options: [{ id: 'active', label }],
  }));
  return WorkbenchSnapshotSchema.parse({
    ...base,
    view: {
      ...view,
      work: { ...view.work, assets, tracks, transitions },
      timeline: { ...view.timeline, clips },
    },
    session: {
      ...base.session,
      configOptions,
      messages: [
        {
          role: 'agent',
          id: 'question',
          items: [
            {
              kind: 'clarification',
              requestId: 'question',
              prompt:
                'Codex keeps working while you answer. Your answer continues the conversation.',
              fields: [
                { id: 'note', kind: 'text', required: false, label: 'Additional answer or note' },
              ],
              status: 'pending',
            },
          ],
        },
      ],
    },
    assetAnalysis: {
      video: {
        status: 'done',
        progress: 1,
        shotCount: 14,
        segmentCount: 2,
        transcriptStatus: 'done',
      },
    },
  });
}

/** 设置页保留同一作品的时间轴节点，但不能继续占用预览或接收全局编辑快捷键。 */
async function checkSettingsNavigation(win: BrowserWindow) {
  const actual = await win.webContents.executeJavaScript(`(async()=>{
    const q=s=>document.querySelector(s);
    const wait=async fn=>{
      for(let i=0;i<150;i++){
        if(fn())return;
        await new Promise(r=>setTimeout(r,20));
      }
      throw Error('设置切换未完成 '+String(fn));
    };
    const clip=q('[data-clip-id="s1"]');
    const clock=()=>q('[aria-label="预览走带条"] div[title]')?.title;
    const intercepted=()=>!window.dispatchEvent(new KeyboardEvent('keydown',{
      ctrlKey:true,key:'a',cancelable:true
    }));
    clip.click();
    await wait(()=>clip.getAttribute('aria-pressed')==='true' && clock());
    const previous=clock();
    const open=async()=>{
      q('button[aria-label="设置"]').click();
      await wait(()=>q('#settings-section')&&!q('[data-transport=play]'));
    };
    await open();
    const hidden=clip.isConnected&&!clip.getClientRects().length;
    const consumed=intercepted();
    const back=[...document.querySelectorAll('button')].find(b=>b.innerText.includes('返回工作台'));
    back.click();
    await wait(()=>q('[data-clip-id="s1"]')?.clientWidth && clock());
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    const restored=clip===q('[data-clip-id="s1"]') && clip.getAttribute('aria-pressed')==='true'
      && previous===clock();
    const reconnected=intercepted();
    await open();
    return {hidden,consumed,restored,reconnected};
  })()`);
  assert.deepEqual(actual, { hidden: true, consumed: false, restored: true, reconnected: true });
  win.webContents.send('workbench:changed', fixture('empty'));
  const released = await win.webContents.executeJavaScript(`(async()=>{
    for(let i=0;i<150;i++){
      if(!document.querySelector('[data-clip-id]') && document.body.innerText.includes('返回首页')) return true;
      await new Promise(r=>setTimeout(r,20));
    }
    return false;
  })()`);
  assert.equal(released, true);
}

async function run() {
  const win = new BrowserWindow({
    show: false,
    useContentSize: true,
    webPreferences: {
      preload: join(process.cwd(), 'preload/index.cjs'),
      backgroundThrottling: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  ipcMain.handle('workbench:dispatch', (_, request: unknown) => {
    assert.deepEqual(request, { type: 'refresh_analysis_cache' });
  });
  ipcMain.handle('workbench:snapshot', () => snapshot('dark'));
  ipcMain.handle('workbench:asset', (_, id: string) =>
    id === 'wav'
      ? { mimeType: 'audio/wav', bytes: tone(16 * 8000) }
      : { mimeType: 'video/mp4', bytes: Uint8Array.of(0) },
  );
  await win.loadFile(join(process.cwd(), 'renderer/renderer/index.html'));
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
    for (const theme of ['dark', 'light'] as const) {
      win.webContents.send('workbench:changed', snapshot(theme));
      const measured = await win.webContents.executeJavaScript(`(async()=>{
        const q=s=>document.querySelector(s);
        for(let i=0;i<100;i++){
          // 素材抽屉默认收起，隐藏子树没有可测量的宽度。
          q('[aria-controls="resource-drawer"][aria-label="素材"][aria-pressed="false"]')?.click();
          if(innerWidth===${width} && innerHeight===${height} && q('#workbench')?.dataset.theme==='${theme}'
            && q('[aria-label="筛选素材类型"]')?.clientWidth && q('[data-waveform]') && q('[data-transition-id][data-compact]'))break;
          await new Promise(r=>setTimeout(r,25));
        }
        const rect=el=>el.getBoundingClientRect();
        const fits=el=>el.scrollWidth<=el.clientWidth+1 && el.clientWidth>0;
        const tag = [...document.querySelectorAll('article span')].find(s=>s.textContent==='视频');
        const duration = tag.nextElementSibling;
        const badge=q('button[title="14 镜头 · 2 句"] span');
        const group=q('[aria-label="筛选素材类型"]');
        const model=q('[aria-label="智能体通道"]');
        const seam=q('[data-transition-id]');
        const clock=q('[data-clip-id="s0"] small');
        const waveform=q('[data-waveform]');
        return {
          window: [innerWidth,innerHeight], theme:q('#workbench').dataset.theme,
          card:document.body.innerText.includes('补充说明（可选）')&&!document.body.innerText.includes('Codex keeps working'),
          duration:duration.textContent,
          separate:rect(tag).bottom<=rect(duration).top && rect(duration).left>=rect(tag.parentElement).left,
          summary:rect(badge).height<20 && getComputedStyle(badge).textOverflow==='ellipsis',
          filters: fits(group) && (fits(group.parentElement)||getComputedStyle(group.parentElement).overflowX==='auto'),
          model:model.innerText.includes('6.3 Astra') && fits(model) && [...model.querySelectorAll('span')].filter(s=>s.innerText.includes('6.3')).every(fits),
          transition:seam.getAttribute('aria-label')==='转场：胶片漏光' && seam.title.startsWith('转场：胶片漏光')
            && !seam.innerText && (!clock.clientWidth || rect(clock).right<=rect(seam).left),
          waveform:rect(waveform).width>rect(waveform.parentElement).width*0.95 && waveform.querySelector('path').getBBox().width > 230,
        };
      })()`);
      assert.deepEqual(measured, {
        window: [width, height],
        theme,
        card: true,
        duration: '1:02:03',
        separate: true,
        summary: true,
        filters: true,
        model: true,
        transition: true,
        waveform: true,
      });
    }
  }
  await checkSettingsNavigation(win);
  win.destroy();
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
