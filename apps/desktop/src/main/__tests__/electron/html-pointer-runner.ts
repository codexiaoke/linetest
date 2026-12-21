import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import { ClipSchema } from '@linetest/contracts';
import { prepareOffscreenFrames, withRasterizer } from '../../domains/export/index.js';
import { writeFramesRaw } from '../../domains/export/video/frame-writer.js';
import type { FrameRasterizer } from '../../domains/export/offscreen-renderer.js';
import { coreDomain } from '../../infra/ports.js';

const view = { aspectRatio: '16:9', widthPx: 960, heightPx: 540 } as const;
const signal = new AbortController().signal;
// 左侧条纹随镜头推近，触发快门细分。右侧黑底唯一亮色是移动箭头的白色描边。
const source = `
export function pointerPath(){
  return [{at:0,x:.6,y:.6},{at:1,x:.72,y:.45,ease:'linear'}]
}
export function renderFrame({timeSec,motion}){
  return {
    html:'<main><aside></aside></main>',
    css:'main{height:100%;background:black}aside{width:45%;height:100%;background:repeating-linear-gradient(90deg,black 0 14px,white 14px 28px)}',
    camera:motion.cameraSequence(timeSec,[
      {at:0,x:.5,y:.5,zoom:1.2,pitch:3,yaw:-5,roll:-.5},
      {at:1,x:.55,y:.5,zoom:2.3,pitch:6,yaw:-8,roll:-2,ease:"linear"}
    ])
  }
}`;

function arrowPixels(bytes: Buffer) {
  let white = 0;
  for (let y = 150; y < 400; y++) {
    for (let x = 500; x < view.widthPx; x++) {
      if (bytes.readUInt8((y * view.widthPx + x) * 4 + 2) > 200) white++;
    }
  }
  return white;
}

type CaptureRaw = NonNullable<FrameRasterizer['captureRaw']>;

async function checkCameraCommit(
  page: Electron.WebContents,
  capture: CaptureRaw,
  html: string,
  next: string,
) {
  const read = async (frame: string) => {
    const result = await capture(frame);
    assert(!Buffer.isBuffer(result));
    return result;
  };
  const still = (end: number) =>
    html.replace('left:576px;', 'left:calc(576px * (1 - 0.5) + ' + end + 'px * 0.5);');
  assert.notEqual(still(576), html);
  const initial = await read(html);
  assert.equal((await read(still(576))).reused, true);
  const moved = await read(still(636));
  assert(!moved.reused && !moved.bytes.equals(initial.bytes));
  // 保留作者节点的引用，核对镜头移动没有重建内容，内容变化则必须重新挂载。
  await page.executeJavaScript(
    'window.before = document.querySelector("[data-lt-content]"); void 0',
  );
  const retained = () =>
    page.executeJavaScript('window.before === document.querySelector("[data-lt-content]")');
  await read(next);
  assert.equal(await retained(), true);
  const changed = next.replace('<aside>', '<aside style="visibility:hidden">');
  assert.notEqual(changed, next);
  await read(changed);
  assert.equal(await retained(), false);
}

async function checkShutterReuse(page: Electron.WebContents, capture: CaptureRaw) {
  const sample = (color: string) =>
    '<div data-lt-camera="" style="width:100vw;height:100vh;transform:perspective(800px) rotateY(2deg);background:' +
    color +
    '"></div>';
  const read = async (color: string) => {
    const raw = await capture(sample(color));
    assert(!Buffer.isBuffer(raw));
    return raw;
  };
  const first = await read('red');
  const second = await read('blue');
  await read('lime');
  const current = await read('black');
  const again = await read('red');
  assert(again.bytes === first.bytes, '重复的快门采样不应再次提交');
  assert.equal(again.reused, false);
  assert.equal(
    await page.executeJavaScript('document.querySelector("[data-lt-camera]").style.background'),
    'black',
  );
  assert.equal((await read('red')).reused, true);
  assert((await read('blue')).bytes === second.bytes);
  assert((await read('black')).bytes === current.bytes);
}

async function run() {
  const work = coreDomain.create('倾斜推镜', '16:9');
  const path = 'scenes/pointer.ts';
  work.tracks[0]?.clips.push(
    ClipSchema.parse({
      id: 'ui',
      title: '移动光标',
      range: { startTick: 0, endTick: 60000 },
      activeTakeId: 'original',
      takes: [
        { id: 'original', label: '演示', payload: { kind: 'custom_scene', runtime: 'html', path } },
      ],
    }),
  );
  const scenes = await prepareOffscreenFrames(work, view, signal, {
    directory: process.cwd(),
    stagedSources: new Map([[path, source]]),
  });
  await withRasterizer(view, signal, async (rasterizer) => {
    const capture = rasterizer.captureRaw;
    assert(capture);
    // 确定性重放上一张底图迟到的 paint，避免回归依赖本机 GPU 负载。
    const page = BrowserWindow.getAllWindows()[0]?.webContents;
    assert(page);
    const send = page.send.bind(page);
    let lastPaint: (() => void) | undefined;
    let repeat = false;
    let injected = 0;
    page.on('paint', (event, dirty, image) => {
      lastPaint = () => page.emit('paint', event, dirty, image);
    });
    page.send = (channel: string, ...args: unknown[]) => {
      const request = args[0];
      if (
        repeat &&
        lastPaint &&
        request &&
        typeof request === 'object' &&
        'method' in request &&
        request.method === 'commitPreparedScene'
      ) {
        injected++;
        lastPaint();
      }
      send(channel, ...args);
    };
    const captureRaw = async (html: string) => {
      const pointer = html.includes('data-lt-pointer=');
      // 先把带箭头的中心帧重放给底图，再把不带箭头的底图重放给下一个中心帧。
      repeat = pointer ? injected === 1 : injected === 0;
      const result = await capture(html);
      if (!pointer) assert.equal(arrowPixels(Buffer.isBuffer(result) ? result : result.bytes), 0);
      return result;
    };
    await writeFramesRaw({
      scenes,
      signal,
      rasterizer,
      captureRaw,
      motionBlur: true,
      progress() {},
      async write(index, bytes) {
        const white = arrowPixels(bytes);
        assert(white > 10, '第 ' + index + ' 帧箭头消失或变暗，亮像素 ' + white);
      },
    });
    assert.equal(injected, 2);
    // 两份 HTML 只有不可见内容变化时，重复像素也是有效结果，不能一直等下一次绘制。
    const { html } = await scenes.at(0, 'export', rasterizer.callPage);
    const png = await rasterizer.capture(html);
    assert(png.equals(await rasterizer.capture(html + '<!--hidden-->')));
    const next = await scenes.at(1, 'export', rasterizer.callPage);
    await checkCameraCommit(page, capture, html, next.html);
    await checkShutterReuse(page, capture);
  });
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
