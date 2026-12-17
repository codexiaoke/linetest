import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { app, nativeImage } from 'electron';
import { VideoToolSchemas, type WorkDocument } from '@linetest/contracts';
import { composeFrame } from '@linetest/scene-runtime';
import { loadCompiledCustomScene } from '../../infra/media/custom-scene-compiler.js';
import { JobQueue } from '../../infra/job-queue.js';
import { exportWorkToMp4 } from '../../domains/export/media-exporter.js';
import {
  OffscreenFrameInspector,
  prepareOffscreenFrames,
  withRasterizer,
} from '../../domains/export/offscreen-renderer.js';
import { sha256 } from '../../infra/media/scene-files.js';
import { videoTool } from '../../agent/video-tools/video-tools.js';
import { containerFixture } from '../fixtures/container-fixtures.js';

const viewport = { aspectRatio: '16:9', widthPx: 640, heightPx: 360 } as const;
const frames = [5, 15, 25];
const ref = { $var: 'price' };

async function run() {
  const ffmpeg = process.env.LINETEST_FFMPEG_PATH;
  assert(ffmpeg);
  const directory = join(process.cwd(), 'variables');
  const image = nativeImage
    .createFromBitmap(Buffer.alloc(64 * 64 * 4, Buffer.from([63, 116, 184, 255])), {
      width: 64,
      height: 64,
    })
    .toPNG();
  const inspector = new OffscreenFrameInspector();
  const fixture = containerFixture(directory, [image], inspector);
  const { editor, repo, signal } = fixture;
  const queue = new JobQueue();
  const setPrice = async (value: number) => {
    const result = await videoTool({
      editor,
      queue,
      frames: inspector,
      name: 'edit_timeline',
      input: {
        summary: '修改售价',
        ops: [{ op: 'set_style', variables: [{ id: 'price', label: '售价', value }] }],
      },
      request: signal,
    });
    const edit = VideoToolSchemas.edit_timeline.output.parse(result);
    assert('card' in edit);
    return edit.card;
  };
  try {
    editor.review((await setPrice(99)).cardId, 'accept');
    const spec = await fixture.propose('overlay_spec_card', {
      title: '参数卡',
      durationSec: 1 / 3,
      props: {
        title: '产品参数',
        rows: [
          { name: '售价', value: ref, unit: '元' },
          { name: '净重', value: 360, unit: '克' },
        ],
      },
    });
    editor.review(spec.card.cardId, 'accept');
    for (const fixed of [false, true]) {
      const tag = await fixture.propose('overlay_price_tag', {
        title: fixed ? '不变价签' : '价签',
        atSec: fixed ? 2 / 3 : 1 / 3,
        durationSec: 1 / 3,
        props: { price: fixed ? 99 : ref },
      });
      editor.review(tag.card.cardId, 'accept');
    }
    await withRasterizer(viewport, signal, async (raster) => {
      const preview = async (work: WorkDocument) => {
        const scenes = await prepareOffscreenFrames(work, viewport, signal, { directory });
        const pixels = async (frameIndex: number) => {
          const frame = await scenes.at(frameIndex, 'inspect', raster.callPage);
          const surface = frame.frame.layers.at(-1)?.surface;
          assert(surface && raster.callPage);
          const compiled = loadCompiledCustomScene(directory, surface.path, surface.runtime);
          const url = await raster.callPage('renderSurfaceFrame', surface, compiled);
          const { html } = composeFrame({
            prepared: scenes.prepared,
            frameIndex,
            viewport,
            customScenes: { [surface.path]: compiled },
            surfaceFrames: { [surface.clipId]: url },
            mediaFrames: { shot0: { 0: 'data:image/png;base64,' + image.toString('base64') } },
          });
          return nativeImage.createFromBuffer(await raster.capture(html)).toBitmap();
        };
        const hashes = new Map<number, string>();
        for (const i of [15, 25, 5, 25, 15, 5]) {
          const hash = sha256(await pixels(i));
          if (hashes.has(i)) assert.equal(hashes.get(i), hash, '乱序重绘不一致');
          hashes.set(i, hash);
        }
        return frames.map((i) => hashes.get(i));
      };
      const render = async (name: string) => {
        const output = join(directory, 'exports', name + '.mp4');
        const rawHashes: string[] = [];
        await exportWorkToMp4(
          repo.work,
          directory,
          { ...viewport, format: 'mp4', fps: repo.work.fps },
          {
            outputPath: output,
            signal,
            ffmpegPath: ffmpeg,
            // 真实编码前记录原始像素，离屏窗口由外层统一回收。
            rasterizer: () => ({
              ...raster,
              dispose() {},
              async captureRaw(html, surfaces) {
                assert(raster.captureRaw);
                const raw = await raster.captureRaw(html, surfaces);
                rawHashes.push(sha256(Buffer.isBuffer(raw) ? raw : raw.bytes));
                return raw;
              },
            }),
          },
        );
        assert.equal(rawHashes.length, 30);
        const bytes = execFileSync(
          ffmpeg,
          ['-nostdin', '-v', 'error', '-i', output, '-pix_fmt', 'gray', '-f', 'rawvideo', '-'],
          { maxBuffer: 8 * 1024 * 1024 },
        );
        const size = viewport.widthPx * viewport.heightPx;
        assert.equal(bytes.length, size * 30);
        return {
          hashes: frames.map((i) => rawHashes[i]),
          decoded: frames.map((i) => bytes.subarray(i * size, (i + 1) * size)),
        };
      };
      const before = await render('before');
      assert.deepEqual(before.hashes, await preview(repo.work));
      const change = await setPrice(199);
      assert.equal(change.summary, '把「售价」改成 199，影响 2 处：参数卡、价签');
      const projected = await preview(editor.previewCard(change.cardId).work);
      assert.equal(repo.work.variables?.[0]?.value, 99);
      editor.review(change.cardId, 'accept');
      const after = await render('after');
      assert.deepEqual(after.hashes, projected);
      assert.deepEqual(after.hashes, await preview(repo.work));
      assert.notEqual(before.hashes[0], after.hashes[0]);
      assert.notEqual(before.hashes[1], after.hashes[1]);
      assert.equal(before.hashes[2], after.hashes[2]);
      // 有损编码后只比较明显亮度变化的像素，防止编码噪声被当作数字变化。
      const changed = after.decoded.map((bytes, i) => {
        const original = before.decoded[i];
        assert(original);
        return bytes.filter((value, k) => Math.abs(value - (original[k] ?? 0)) > 55).length;
      });
      assert((changed[0] ?? 0) > 10 && (changed[1] ?? 0) > 10, JSON.stringify(changed));
      editor.review(change.cardId, 'undo');
      assert.deepEqual(before.hashes, await preview(repo.work));
      console.info(
        JSON.stringify({ frames, changed, previewMatchesExport: true, undoRestored: true }),
      );
    });
  } finally {
    queue.close();
    fixture.close();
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
