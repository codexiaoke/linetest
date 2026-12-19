import assert from 'node:assert/strict';
import { app } from 'electron';
import { withRasterizer } from '../../domains/export/index.js';

app.setPath('userData', process.cwd());
app.on('window-all-closed', () => {});

/** 边框只有一个物理像素，可以同时检出视口被工作区裁小、居中偏移、缩放和错误裁切。 */
async function run() {
  for (const [widthPx, heightPx] of [
    [640, 360],
    [1280, 720],
    [1920, 1080],
    [1080, 1920],
    [3840, 2160],
  ] as const) {
    const aspectRatio = widthPx < heightPx ? '9:16' : '16:9';
    const html =
      '<div style="box-sizing:border-box;width:100vw;height:100vh;border:1px solid red;background:blue"></div>';
    await withRasterizer(
      { widthPx, heightPx, aspectRatio },
      new AbortController().signal,
      async (r) => {
        const png = await r.capture(html);
        assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [widthPx, heightPx]);
        assert(r.captureRaw);
        const raw = await r.captureRaw(html);
        const bytes = Buffer.isBuffer(raw) ? raw : raw.bytes;
        assert.equal(bytes.length, widthPx * heightPx * 4);
        const pixel = (x: number, y: number) => bytes.readUInt32LE((y * widthPx + x) * 4);
        for (const x of [0, widthPx - 1]) {
          assert.equal(pixel(x, 0), 0xffff0000);
          assert.equal(pixel(x, heightPx - 1), 0xffff0000);
        }
        assert.equal(pixel(1, 1), 0xff0000ff);
        assert.equal(pixel(widthPx - 2, heightPx - 2), 0xff0000ff);
        // 快速交替两色，确认变更帧不会误用尺寸调整或上一帧的 paint。
        for (const color of ['lime', 'blue', 'lime']) {
          const next: Awaited<ReturnType<typeof r.captureRaw>> = await r.captureRaw(
            html.replace('blue', color),
          );
          const bitmap: Buffer = Buffer.isBuffer(next) ? next : next.bytes;
          assert.equal(
            bitmap.readUInt32LE((widthPx + 1) * 4),
            color === 'lime' ? 0xff00ff00 : 0xff0000ff,
          );
        }
      },
    );
    console.log('viewport', widthPx, heightPx);
  }
}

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
