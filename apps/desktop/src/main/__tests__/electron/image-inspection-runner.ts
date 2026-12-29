import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, nativeImage } from 'electron';
import { VideoToolSchemas } from '@linetest/contracts';
import { ingestAsset } from '../../domains/media/ingest/asset-ingest.js';
import { JobQueue } from '../../infra/job-queue.js';
import { OffscreenFrameInspector } from '../../domains/export/offscreen-renderer.js';
import { coreDomain } from '../../infra/ports.js';
import { SessionLog } from '../../domains/work/storage/session-log.js';
import { videoTool } from '../../agent/video-tools/video-tools.js';
import { WorkEditor } from '../../domains/work/editor/work-editor.js';
import { WorkRepository } from '../../domains/work/storage/work-repository.js';

function screenshot(width: number, height: number) {
  // 上半透明、下半纯红，既能检查白底，也能识别误用的占位图。
  const pixels = Buffer.alloc(width * height * 4);
  pixels.fill(Buffer.from([0, 0, 255, 255]), pixels.length / 2);
  return nativeImage.createFromBitmap(pixels, { width, height }).toPNG();
}

function checkPixels(data: string, whiteTop: boolean, x = 0.5, y = 0.75) {
  const bytes = Buffer.from(data, 'base64');
  assert.equal(bytes.readUInt16BE(0), 0xffd8);
  const image = nativeImage.createFromBuffer(bytes);
  const { width, height } = image.getSize();
  const pixels = image.toBitmap();
  const pixel = (row: number) => {
    const offset = 4 * (Math.floor(height * row) * width + Math.floor(width * x));
    return pixels.subarray(offset, offset + 3);
  };
  if (whiteTop) assert(pixel(0.25).every((channel) => channel > 245));
  const red = pixel(y);
  assert(
    red.readUInt8(0) < 10 && red.readUInt8(1) < 10 && red.readUInt8(2) > 245,
    `红色区域像素异常 ${width}×${height} @${x},${y} BGR ${red.toString('hex')}`,
  );
  return { width, height };
}

function checkComparison(data: string, cropped: boolean) {
  const image = nativeImage.createFromBuffer(Buffer.from(data, 'base64'));
  const { width, height } = image.getSize();
  assert.deepEqual({ width, height }, { width: 960, height: 540 });
  const pixels = image.toBitmap();
  function check(x: number, y: number, bgr: number[]) {
    const offset = 4 * (Math.floor(height * y) * width + Math.floor(width * x));
    const color = pixels.subarray(offset, offset + 3);
    assert(
      bgr.every((v, i) => Math.abs(v - color.readUInt8(i)) < 10),
      `对照图 ${x},${y} 应为 ${bgr}，实际 ${[...color]}`,
    );
  }
  // 作品左半为蓝色，取景推近后全屏变绿。截图上白下红，左半窗口叠加后应为紫色。
  check(0.1, 0.35, cropped ? [255, 0, 0] : [0, 255, 0]);
  check(0.65, 0.34, [0, 0, 255]);
  check(0.65, 0.15, [255, 255, 255]);
  if (cropped) {
    check(0.9, 0.34, [20, 17, 16]);
    check(0.5, 0.875, [128, 0, 128]);
    check(0.3, 0.875, [36, 33, 32]);
  } else {
    check(0.75, 0.01, [20, 17, 16]);
    check(0.5, 0.875, [0, 128, 128]);
  }
}

async function run() {
  const directory = join(process.cwd(), 'work');
  const repo = WorkRepository.create(directory, coreDomain.create('查看图片', '16:9'));
  const queue = new JobQueue();
  const log = new SessionLog(repo.index, () => {});
  const editor = new WorkEditor(repo, log, coreDomain, () => {});
  const inspector = new OffscreenFrameInspector();
  const signal = new AbortController().signal;
  const call = (name: Parameters<typeof videoTool>[0]['name'], input: unknown) =>
    videoTool({ editor, queue, frames: inspector, name, input, request: signal });
  try {
    const file = join(process.cwd(), '截图.png');
    writeFileSync(file, screenshot(2400, 1200));
    const { asset, commands } = await ingestAsset(directory, repo.work, file, {
      type: 'import_asset',
    });
    editor.command(commands);
    const inspected = VideoToolSchemas.inspect_media.output.parse(
      await call('inspect_media', { assetId: asset.id, framesAtSec: [28] }),
    );
    assert('image' in inspected && inspected.image);
    const { image, imageSize } = inspected;
    assert.deepEqual(imageSize, { width: 2400, height: 1200 });
    assert.deepEqual(checkPixels(image.data, true), { width: 2000, height: 1000 });
    const small = await inspector.inspectImage(screenshot(48, 96), signal);
    assert.deepEqual(checkPixels(small.data, true), { width: 48, height: 96 });
    const edit = VideoToolSchemas.edit_timeline.output.parse(
      await call('edit_timeline', {
        summary: '检查截图',
        ops: [{ op: 'place_media', assetId: asset.id, title: '截图', durationSec: 1, zoom: false }],
      }),
    );
    assert('card' in edit);
    const { card } = edit;
    async function checkFrame(cardId: string) {
      const preview = VideoToolSchemas.preview_canvas.output.parse(
        await call('preview_canvas', { atSec: [28 / 30], aspectRatio: '16:9', cardId }),
      );
      assert('frames' in preview && preview.mode === 'frames');
      const { frames } = preview;
      assert.equal(frames[0]?.frameIndex, 28);
      assert(frames[0]?.image);
      checkPixels(frames[0].image.data, false);
    }
    // 取下半幅红色区域。未裁切、先压缩再裁切或只裁切拼图中的一格都会失败。
    const region = [0.25, 0.5, 0.5, 0.5];
    const crop = VideoToolSchemas.preview_canvas.output.options[0];
    const detail = crop.parse(
      await call('preview_canvas', { cardId: card.cardId, atSec: [0], region }),
    );
    assert.equal(detail.cardId, card.cardId);
    assert(detail.frames[0]?.image);
    assert.deepEqual(checkPixels(detail.frames[0].image.data, false, 0.5, 0.15), {
      width: 960,
      height: 540,
    });
    const pair = crop.parse(
      await call('preview_canvas', {
        cardId: card.cardId,
        rangeSec: [0, 0.5],
        sampleCount: 2,
        region,
      }),
    );
    assert.equal(pair.cardId, card.cardId);
    assert(pair.contactSheet);
    for (const x of [0.25, 0.75]) checkPixels(pair.contactSheet.data, false, x, 0.41);

    // 重复时刻在同一选区只抽一次，不同选区独立成图；待审原图上半透明，下半纯红。
    const batch = crop.parse(
      await call('preview_canvas', {
        cardId: card.cardId,
        batch: [
          { atSec: [0, 0.001], region: [0, 0, 0.5, 1] },
          { rangeSec: [0, 0.5], sampleCount: 2, region },
          { rangeSec: [0.999, 1], sampleCount: 5, region },
        ],
      }),
    );
    assert.equal(batch.cardId, card.cardId);
    assert.deepEqual(
      batch.frames.map((f) => f.frameIndex),
      [0, 0, 14, 29],
    );
    assert.deepEqual(
      batch.sheets?.map((part) => part.frameCount),
      [1, 2, 1],
    );
    const [left, bottom, end] = batch.sheets ?? [];
    assert(left?.image && bottom?.image && end?.image);
    assert.deepEqual(checkPixels(left.image.data, false), { width: 853, height: 960 });
    for (const x of [0.25, 0.75]) checkPixels(bottom.image.data, false, x, 0.41);
    checkPixels(end.image.data, false, 0.5, 0.15);
    await checkFrame(card.cardId);
    editor.review(card.cardId, 'accept');
    const board = VideoToolSchemas.preview_canvas.output.parse(
      await call('preview_canvas', { sampleCount: 2 }),
    );
    assert('frames' in board && board.mode === 'storyboard' && board.contactSheet);
    checkPixels(board.contactSheet.data, false, 0.25, 0.63);
    assert(
      board.frames.every((frame) =>
        frame.issues.every((issue) => issue.kind !== 'media_decode_failed'),
      ),
    );
    editor.history('undo');
    const scene = VideoToolSchemas.write_scene.output.parse(
      await call('write_scene', {
        summary: '用截图绘制画面',
        label: '截图',
        title: '示例',
        durationSec: 1,
        takeId: 'draw',
        fileName: 'draw.ts',
        runtime: 'canvas2d',
        code: `export async function setup(env) {return {ref:await env.assets.loadImage('${asset.id}')}}
        export function renderFrame(ctx,state) {ctx.ctx2d.drawImage(state.ref,0,0,ctx.width,ctx.height)}`,
      }),
    );
    await checkFrame(scene.card.cardId);
    editor.review(scene.card.cardId, 'reject');
    async function checkMotionTrace() {
      const movement = VideoToolSchemas.write_scene.output.parse(
        await call('write_scene', {
          summary: '移动图案',
          label: '位移',
          title: '测试移动',
          durationSec: 1,
          runtime: 'canvas2d',
          code: `export function renderFrame(ctx) {
          const c=ctx.ctx2d;
          c.fillStyle='black'; c.fillRect(0,0,ctx.width,ctx.height);
          c.fillStyle='white';
          c.fillRect(100+ctx.localFrame*6,80,24,24);
          c.fillRect(118+ctx.localFrame*6,71,12,12);
        }`,
        }),
      );
      const cardId = movement.card.cardId;
      const focus = { rangeSec: [0, 5 / 30], sampleCount: 5, region: [0, 0, 0.2, 0.3] };
      const local = VideoToolSchemas.preview_canvas.output.parse(
        await call('preview_canvas', { cardId, ...focus }),
      );
      assert('frames' in local && local.motionTrace);
      const { stepPx, tracks } = local.motionTrace;
      const measured = tracks[0];
      assert(measured);
      assert.deepEqual(
        local.frames.map((f) => f.frameIndex),
        [0, 1, 2, 3, 4],
      );
      assert(measured.dxPx.every((v, i) => v !== null && Math.abs(v - (i - 2) * 6) <= stepPx));
      assert(measured.dyPx.every((v) => v === 0));
      const byTime = VideoToolSchemas.preview_canvas.output.parse(
        await call('preview_canvas', {
          cardId,
          atSec: local.frames.map((f) => f.timeSec),
          region: focus.region,
        }),
      );
      assert('frames' in byTime);
      assert.deepEqual(byTime.motionTrace, local.motionTrace);
      const grouped = VideoToolSchemas.preview_canvas.output.parse(
        await call('preview_canvas', { cardId, batch: [{ atSec: [0, 1 / 30, 2 / 30] }, focus] }),
      );
      assert('frames' in grouped && grouped.sheets);
      assert.equal(grouped.sheets[0]?.motionTrace, undefined);
      assert.deepEqual(grouped.sheets[1]?.motionTrace, local.motionTrace);
      editor.review(cardId, 'reject');
    }
    await checkMotionTrace();
    const replica = VideoToolSchemas.write_scene.output.parse(
      await call('write_scene', {
        runtime: 'html',
        summary: '对照截图',
        label: '界面',
        durationSec: 1,
        clickSound: false,
        code: `export function renderFrame(){ return {
          html:'<div style="width:100%;height:100%;background:linear-gradient(90deg,blue 50%,lime 50%)"></div>',
          camera:{x:.75,y:.5,zoom:2}
        }}`,
      }),
    );
    for (const cropped of [true, false]) {
      const result = VideoToolSchemas.preview_canvas.output.parse(
        await call('preview_canvas', {
          cardId: replica.card.cardId,
          atSec: [0],
          compareWith: {
            assetId: asset.id,
            ...(cropped && { region: [0, 0, 0.5, 1], ignoreCamera: true }),
          },
        }),
      );
      assert('frames' in result && result.frames[0]?.image && !result.contactSheet);
      checkComparison(result.frames[0].image.data, cropped);
    }
    inspector.clearHtmlLayouts();
  } finally {
    queue.close();
    repo.close();
  }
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
