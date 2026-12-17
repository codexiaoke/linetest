import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, nativeImage } from 'electron';
import { VideoToolSchemas } from '@linetest/contracts';
import { readReadyVideoProxy } from '../../domains/media/ingest/proxy-manager.js';
import { OffscreenFrameInspector } from '../../domains/export/offscreen-renderer.js';
import {
  acceptCardRequest,
  callDirector,
  currentWork,
  withMediaWork,
} from '../fixtures/media-fixtures.js';

// 随包 FFmpeg 只能解 VP9，借用 Chromium 编码两秒黑白测试画面，再用 IVF 时间戳生成变帧率样本。
async function encodeVp9() {
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  try {
    const html = join(process.cwd(), 'encoder.html');
    writeFileSync(html, '<!doctype html>');
    await win.loadFile(html);
    const chunks: number[][] = await win.webContents.executeJavaScript(`(async () => {
      const canvas = new OffscreenCanvas(854,480);
      const context = canvas.getContext('2d');
      const chunks = [];
      const encoder = new VideoEncoder({
        output(chunk) {
          const bytes = new Uint8Array(chunk.byteLength);
          chunk.copyTo(bytes);
          chunks.push(Array.from(bytes));
        }, error(e) { throw e }
      });
      encoder.configure({codec:'vp09.00.31.08', width:854, height:480, framerate:60, bitrate:300000, latencyMode:'realtime'});
      for (let i=0;i<120;i++) {
        context.fillStyle = i<60?'black':'white';
        context.fillRect(0,0,854,480);
        const frame = new VideoFrame(canvas, {timestamp:Math.round(i*1e6/60)});
        encoder.encode(frame,{keyFrame:i%30===0});
        frame.close();
      }
      await encoder.flush();
      encoder.close();
      return chunks;
    })()`);
    assert.equal(chunks.length, 120);
    return chunks.map((chunk) => Buffer.from(chunk));
  } finally {
    win.destroy();
  }
}

function webm(ffmpeg: string, chunks: Buffer[], variable: boolean, offset: number, audio: number) {
  const header = Buffer.alloc(32);
  header.write('DKIF');
  header.writeUInt16LE(32, 6);
  header.write('VP90', 8);
  header.writeUInt16LE(854, 12);
  header.writeUInt16LE(480, 14);
  header.writeUInt32LE(120, 16);
  header.writeUInt32LE(1, 20);
  header.writeUInt32LE(120, 24);
  const frames: Buffer[] = [header];
  for (const [index, chunk] of chunks.entries()) {
    const timestamp = index * 2 + Number(variable && index > 30 && index < 60 && index % 2 === 1);
    const h = Buffer.alloc(12);
    h.writeUInt32LE(chunk.length);
    h.writeBigUInt64LE(BigInt(timestamp), 4);
    frames.push(h, chunk);
  }
  const base = join(process.cwd(), 'sample-' + variable + '-' + offset + '-' + audio);
  writeFileSync(base + '.ivf', Buffer.concat(frames));
  execFileSync(ffmpeg, [
    '-v',
    'error',
    '-i',
    base + '.ivf',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=' + audio,
    '-c:v',
    'copy',
    '-c:a',
    'opus',
    '-strict',
    'experimental',
    '-output_ts_offset',
    String(offset),
    base + '.webm',
  ]);
  return base + '.webm';
}

async function verifyEdit(host: Parameters<typeof callDirector>[0], assetId: string) {
  const original = VideoToolSchemas.inspect_media.output.parse(
    await callDirector(host, 'inspect_media', { assetId, framesAtSec: [0, 0.75, 1.5, 1.95] }),
  );
  assert('sourceFrames' in original);
  assert.equal(original.sourceFrames?.length, 4);
  // 取黑场和白场各一段，跨越原片切点并跳过中间空隙。
  const proposal = VideoToolSchemas.edit_timeline.output.parse(
    await callDirector(host, 'edit_timeline', {
      summary: '精剪',
      ops: [
        { op: 'place_media', assetId, inSec: 0.1, outSec: 0.6, keepAudio: true },
        { op: 'place_media', assetId, inSec: 1.3, outSec: 1.8, keepAudio: true },
      ],
    }),
  );
  assert('card' in proposal);
  assert.equal(proposal.createdClipIds?.length, 2);
  const cardId = proposal.card.cardId;
  const preview = async (frameIndices: number[]) => {
    const result = VideoToolSchemas.preview_canvas.output.parse(
      await callDirector(host, 'preview_canvas', {
        atSec: frameIndices.map((f) => f / 30),
        aspectRatio: '16:9',
        cardId,
      }),
    );
    assert('frames' in result && result.mode === 'frames');
    assert.deepEqual(
      result.frames.map((f) => f.frameIndex),
      frameIndices,
    );
    return result;
  };
  const last = 30 - 1; // 两个半秒片段共 30 帧。
  const sheet = await preview([last, 0, 5, last - 5]);
  const errors = sheet.frames.flatMap((f) =>
    f.issues.filter((i) => i.kind === 'media_decode_failed'),
  );
  assert.deepEqual(errors, []);
  assert(sheet.contactSheet);
  for (const frame of [0, last]) {
    const shot = (await preview([frame])).frames[0];
    assert(shot?.image);
    const sample = nativeImage
      .createFromBuffer(Buffer.from(shot.image.data, 'base64'))
      .resize({ width: 1, height: 1 })
      .toBitmap()
      .readUInt8();
    assert(frame === 0 ? sample < 50 : sample > 200, String(sample));
  }
  await host.dispatch(acceptCardRequest(host, cardId));
  const clip = currentWork(host).tracks.find((t) => t.kind === 'main')?.clips[0];
  assert(clip);
  const inspected = VideoToolSchemas.inspect_work.output.parse(
    await callDirector(host, 'inspect_work', { clipId: clip.id }),
  );
  assert.equal(inspected.clips?.[0]?.clip.id, clip.id);
  assert.equal(inspected.clips?.[0]?.clip.originalAudio, 'on');
  return errors;
}

async function run() {
  const { LINETEST_FFMPEG_PATH: ffmpeg, LT_TEST_RESOURCES: resources } = process.env;
  assert(ffmpeg && resources);
  symlinkSync(resources, join(app.getAppPath(), 'resources'), 'junction');
  const chunks = await encodeVp9();
  for (const [variable, offset, audio] of [
    [false, 0, 2],
    [true, 0, 2],
    [false, 1, 2],
    [true, 1, 2],
    [false, 0, 2.35],
  ] as const) {
    const file = webm(ffmpeg, chunks, variable, offset, audio);
    await withMediaWork(
      async (host, directory) => {
        await host.dispatch({ type: 'import_asset', filePath: file });
        const asset = currentWork(host).assets[0];
        assert(asset);
        const assetId = asset.id;
        await host['current']?.analysis.settled();
        for (
          let n = 0;
          n < 300 && host.getSnapshot().videoProxies[assetId]?.status === 'pending';
          n++
        )
          await delay(25);
        const proxy = host.getSnapshot().videoProxies[assetId];
        assert.equal(proxy?.status, 'ready', JSON.stringify(proxy));
        const index = readReadyVideoProxy(directory, asset)?.index;
        assert(index);
        assert.equal(index.sourceFrameTicks.length, 120);
        assert(Math.abs((asset.durationTicks ?? 0) / 60000 - audio) < 0.03);
        if (variable)
          assert(
            index.sourceFrameTicks.some((tick, i, ticks) => tick - (ticks[i - 1] ?? 0) > 1300),
          );
        const errors = await verifyEdit(host, assetId);
        console.info(
          JSON.stringify({
            variable,
            offset,
            audio,
            frames: index.sourceFrameTicks.length,
            errors,
          }),
        );
      },
      { frames: new OffscreenFrameInspector() },
    );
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
