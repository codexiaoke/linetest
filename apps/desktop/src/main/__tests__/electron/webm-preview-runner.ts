import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, nativeImage } from 'electron';
import { AutoEditBranches, PreviewBranches, VideoToolSchemas } from '@linetest/contracts';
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
        // 固定识别结果以命中真实口播精剪流程，识别不连接服务。
        host['speechRecognition'].transcribe = async () => ({
          protocol: 'linetest-asr/1',
          engine: { name: '合成转写', model: '测试' },
          segments: [
            {
              text: '开场',
              startTick: 6000,
              endTick: 36000,
              words: [{ text: '开场', startTick: 6000, endTick: 36000 }],
            },
            {
              text: '结束',
              startTick: 78000,
              endTick: 108000,
              words: [{ text: '结束', startTick: 78000, endTick: 108000 }],
            },
          ],
        });
        await host.dispatch({
          type: 'save_speech_recognition',
          config: {
            driver: 'mcp',
            command: process.execPath,
            args: '',
            toolName: 'transcribe_audio',
            language: 'zh',
          },
        });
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
        const original = VideoToolSchemas.inspect_asset.output.parse(
          await callDirector(host, 'inspect_asset', { assetId, frameAtSec: [0, 0.75, 1.5, 1.95] }),
        );
        assert.equal(original.sourceFrames?.length, 4);
        const proposal = AutoEditBranches.talking_head_cut.output.parse(
          await callDirector(host, 'propose_auto_edit', {
            kind: 'talking_head_cut',
            summary: '精剪',
            assetId,
          }),
        );
        const cardId = proposal.card.cardId;
        const preview = async (frameIndices: number[]) =>
          PreviewBranches.frames.output.parse(
            await callDirector(host, 'preview', {
              mode: 'frames',
              frameIndices,
              aspectRatio: '16:9',
              cardId,
            }),
          );
        const last = Math.ceil(proposal.editedDurationTicks / 2000) - 1;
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
        const inspected = await callDirector(host, 'inspect_clip', { clipId: clip.id });
        assert('clip' in inspected && inspected.clip.id === clip.id);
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
