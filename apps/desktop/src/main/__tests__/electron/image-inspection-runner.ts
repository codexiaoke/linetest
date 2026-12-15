import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, nativeImage } from 'electron';
import { PreviewBranches, VideoToolSchemas } from '@linetest/contracts';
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
  assert(red.readUInt8(0) < 10 && red.readUInt8(1) < 10 && red.readUInt8(2) > 245);
  return { width, height };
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
    const { image, imageSize } = VideoToolSchemas.inspect_asset.output.parse(
      await call('inspect_asset', { assetId: asset.id, frameAtSec: [28] }),
    );
    assert(image);
    assert.deepEqual(imageSize, { width: 2400, height: 1200 });
    assert.deepEqual(checkPixels(image.data, true), { width: 2000, height: 1000 });
    const small = await inspector.inspectImage(screenshot(48, 96), signal);
    assert.deepEqual(checkPixels(small.data, true), { width: 48, height: 96 });
    const range = { startTick: 0, endTick: 60_000 };
    const payload = { kind: 'media', assetId: asset.id, sourceRange: range };
    const clip = {
      id: 'pic',
      title: '截图',
      range,
      activeTakeId: 'a',
      takes: [{ id: 'a', label: '截图', payload }],
    };
    const { card } = VideoToolSchemas.propose_timeline_edit.output.parse(
      await call('propose_timeline_edit', {
        summary: '检查截图',
        commands: [{ type: 'add_clip', trackId: 'main', clip }],
      }),
    );
    async function checkFrame(cardId: string) {
      const { frames } = PreviewBranches.frames.output.parse(
        await call('preview', { mode: 'frames', frameIndices: [28], aspectRatio: '16:9', cardId }),
      );
      assert(frames[0]?.image);
      checkPixels(frames[0].image.data, false);
    }
    await checkFrame(card.cardId);
    editor.review(card.cardId, 'accept');
    const board = PreviewBranches.storyboard.output.parse(
      await call('preview', { mode: 'storyboard', sampleCount: 2 }),
    );
    assert(board.contactSheet);
    checkPixels(board.contactSheet.data, false, 0.25, 0.63);
    assert(
      board.frames.every((frame) =>
        frame.issues.every((issue) => issue.kind !== 'media_decode_failed'),
      ),
    );
    editor.history('undo');
    const scene = VideoToolSchemas.propose_custom_scene.output.parse(
      await call('propose_custom_scene', {
        summary: '用截图绘制画面',
        label: '截图',
        clipTitle: '示例',
        durationTicks: 60_000,
        takeId: 'draw',
        fileName: 'draw.ts',
        runtime: 'canvas2d',
        code: `export async function setup(env) {return {ref:await env.assets.loadImage('${asset.id}')}}
        export function renderFrame(ctx,state) {ctx.ctx2d.drawImage(state.ref,0,0,ctx.width,ctx.height)}`,
      }),
    );
    await checkFrame(scene.card.cardId);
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
