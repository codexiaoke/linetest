import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, nativeImage } from 'electron';
import {
  CONTAINER_TEMPLATE_IDS,
  isContainerTemplateId,
  NEWS_PRODUCT_OVERLAY_IDS,
  type NormalizedRect,
} from '@linetest/contracts';
import { composeFrame, containerLayout, type FrameViewport } from '@linetest/scene-runtime';
import { buildSceneTemplate } from '../../domains/templates/stage/scene-templates.js';
import {
  loadCompiledCustomScene,
  transpileCustomSceneSource,
} from '../../infra/media/custom-scene-compiler.js';
import { exportWorkToMp4 } from '../../domains/export/media-exporter.js';
import {
  OffscreenFrameInspector,
  prepareOffscreenFrames,
  withRasterizer,
} from '../../domains/export/offscreen-renderer.js';
import { sha256 } from '../../infra/media/scene-files.js';
import { containerFixture } from '../fixtures/container-fixtures.js';

const colors = [Buffer.from([81, 112, 243, 255]), Buffer.from([160, 194, 34, 255])];
const images = colors.map((color) =>
  nativeImage.createFromBitmap(Buffer.alloc(64 * 64 * 4, color), { width: 64, height: 64 }).toPNG(),
);

function checkEdges(
  bitmap: Buffer,
  { widthPx: w, heightPx: h }: FrameViewport,
  box: NormalizedRect,
  slot: number,
) {
  const color = colors[slot];
  assert(color);
  const isMedia = (x: number, y: number) => {
    const at = 4 * (Math.round(y) * w + Math.round(x));
    return bitmap.subarray(at, at + 4).equals(color);
  };
  const x = box.x * w,
    y = box.y * h,
    right = x + box.width * w,
    bottom = y + box.height * h;
  const cx = (x + right) / 2,
    cy = (y + bottom) / 2;
  assert(isMedia(cx, cy), '洞口中心颜色错误 ' + slot);
  if (box.width === 1) return;
  // 在直边内外各一个像素取样，避开屏幕上方居中的刘海。
  const tx = x + box.width * w * 0.25;
  for (const [edge, axis, along, sign] of [
    [x, 0, cy, 1],
    [right, 0, cy, -1],
    [y, 1, tx, 1],
    [bottom, 1, tx, -1],
  ] as const) {
    const sample = (pos: number) => (axis ? isMedia(along, pos) : isMedia(pos, along));
    assert(
      sample(edge + (sign === 1 ? 1 : -2)) && !sample(edge + (sign === 1 ? -2 : 1)),
      '洞口边缘偏移 ' + edge,
    );
  }
}

function checkLaptopMockupPixels(
  pixels: Buffer,
  viewport: FrameViewport,
  screen: NormalizedRect,
  portrait: boolean,
) {
  const { widthPx: w, heightPx: h } = viewport;
  const scale = (screen.width * w) / 1408;
  // 在底座中部横扫，防止设备外框的深色渐变再被误用于底座。
  const y = Math.round((screen.y + screen.height) * h + 45 * scale);
  const samples = [0.2, 0.35, 0.5, 0.65, 0.8].flatMap((fraction) => {
    const offset = (y * w + Math.round(w * fraction)) * 4;
    return [...pixels.subarray(offset, offset + 3)];
  });
  assert(Math.min(...samples) > 175 && Math.max(...samples) - Math.min(...samples) < 8);
  if (!portrait) return;
  const midY = (screen.y + screen.height / 2) * h;
  // 机身外沿取亮色边框的首末像素，实际机身应占竖屏宽度约九成。
  const row = pixels.subarray(Math.round(midY) * w * 4, (Math.round(midY) + 1) * w * 4);
  const rim = (channel: number, index: number) => index % 4 === 1 && channel > 145;
  const bodyWidth = (row.findLastIndex(rim) - row.findIndex(rim)) / 4 + 1;
  assert(bodyWidth / w > 0.89 && bodyWidth / w < 0.92);
  assert(midY > h * 0.44 && midY < h * 0.49);
  assert(y < h * 0.7);
}

async function run() {
  const ffmpeg = process.env.LINETEST_FFMPEG_PATH;
  assert(ffmpeg);
  const newsProduct = process.env.LINETEST_TEST_NEWS_PRODUCT === '1';
  const shots = newsProduct
    ? process.env.LINETEST_NEWS_PRODUCT_SHOTS
    : process.env.LINETEST_CONTAINER_SHOTS;
  if (shots) mkdirSync(shots, { recursive: true });
  for (const id of newsProduct ? NEWS_PRODUCT_OVERLAY_IDS : CONTAINER_TEMPLATE_IDS) {
    const directory = join(process.cwd(), id);
    const props =
      id === 'overlay_split_screen' ? { firstLabel: '原画', secondLabel: '调色后' } : {};
    const layout = isContainerTemplateId(id) ? containerLayout(id, props) : undefined;
    const frameIndex = layout ? 0 : 12;
    const fixture = containerFixture(
      directory,
      images.slice(0, layout?.['16:9'].length ?? 1),
      new OffscreenFrameInspector(),
    );
    const { editor, repo, signal } = fixture;
    try {
      if (layout) fixture.positionMedia(layout);
      const { card } = await fixture.propose(id, layout ? { props } : {});
      const preview = editor.previewCard(card.cardId);
      editor.review(card.cardId, 'accept');
      for (const aspectRatio of ['16:9', '9:16'] as const) {
        const portrait = aspectRatio === '9:16';
        const viewport = {
          aspectRatio,
          widthPx: portrait ? 1080 : 1920,
          heightPx: portrait ? 1920 : 1080,
        };
        const name = id + '-' + aspectRatio.replace(':', 'x');
        const staged = await prepareOffscreenFrames(preview.work, viewport, signal, {
          directory,
          allowExternal: false,
          stagedSources: preview.stagedSources,
        });
        const base = await prepareOffscreenFrames(repo.work, viewport, signal, { directory });
        await withRasterizer(viewport, signal, async (raster) => {
          const inspect = async (frames: typeof base) =>
            raster.capture((await frames.at(frameIndex, 'inspect', raster.callPage)).html);
          // 预览走 composeFrame 的独立素材帧与表面帧入口，保留真实时间元数据。
          const selected = await base.at(frameIndex, 'inspect', raster.callPage);
          const surface = selected.frame.layers.at(-1)?.surface;
          assert(surface && raster.callPage);
          const compiled = loadCompiledCustomScene(directory, surface.path, surface.runtime);
          const url = await raster.callPage('renderSurfaceFrame', surface, compiled);
          const previewHtml = composeFrame({
            prepared: base.prepared,
            frameIndex,
            viewport,
            customScenes: { [surface.path]: compiled },
            surfaceFrames: { [surface.clipId]: url },
            mediaFrames: Object.fromEntries(
              fixture.media.map(({ clipId }, i) => [
                clipId,
                { 0: 'data:image/png;base64,' + images[i]?.toString('base64') },
              ]),
            ),
          }).html;
          const png = await raster.capture(previewHtml);
          if (shots) writeFileSync(join(shots, name + '.png'), png);
          const pixels = nativeImage.createFromBuffer(png).toBitmap();
          const expected = sha256(pixels);
          assert.equal(
            sha256(nativeImage.createFromBuffer(await raster.capture(selected.html)).toBitmap()),
            expected,
          );
          if (!layout) {
            assert.deepEqual(selected.issues, []);
            assert(selected.frame.layers.at(-1)?.elements.some((element) => element.id === id));
          }
          layout?.[aspectRatio].forEach((box, i) => checkEdges(pixels, viewport, box, i));
          // 直接检查叠加层，避免底板空白或另一槽的像素被误认为外框。
          const overlay = nativeImage.createFromDataURL(url).toBitmap();
          if (!isContainerTemplateId(id)) {
            // 旧作品的无绑定源码内置固定布局。新提案没有可避让的目标时，横竖版均须逐字节相同。
            const legacy = buildSceneTemplate(id);
            const source = transpileCustomSceneSource(legacy.code, surface.path, surface.runtime);
            const previous = await raster.callPage(
              'renderSurfaceFrame',
              { ...surface, props: legacy.defaultProps },
              source,
            );
            assert(
              overlay.equals(nativeImage.createFromDataURL(previous).toBitmap()),
              name + ' 旧版像素变化',
            );
          }
          const alpha = (x: number, y: number) =>
            overlay[(Math.round(y) * viewport.widthPx + Math.round(x)) * 4 + 3];
          for (const box of layout?.[aspectRatio] ?? []) {
            if (box.width === 1) continue;
            const left = box.x * viewport.widthPx;
            const midY = (box.y + box.height / 2) * viewport.heightPx;
            assert.equal(alpha(left - 2, midY), 255);
            assert.equal(alpha(left + 1, midY), 0);
          }
          if (layout && id === 'overlay_laptop_mockup') {
            const [screen] = layout[aspectRatio];
            assert(screen);
            checkLaptopMockupPixels(pixels, viewport, screen, portrait);
          }
          assert.equal(
            sha256(nativeImage.createFromBuffer(await inspect(staged)).toBitmap()),
            expected,
          );
          for (const web of [false, true]) {
            let pipeline = '',
              hash = '';
            await exportWorkToMp4(
              repo.work,
              directory,
              { ...viewport, format: 'mp4', fps: repo.work.fps },
              {
                outputPath: join(directory, 'exports', name + web + '.mp4'),
                signal,
                clipWindow: { startFrame: frameIndex, endFrame: frameIndex + 1 },
                ffmpegPath: web ? join(directory, 'no-ffmpeg') : ffmpeg,
                onTiming(report) {
                  pipeline = report.pipeline;
                },
                // 使用同一个真实离屏窗口，记录进入有损编码器前的 BGRA，窗口由外层统一释放。
                rasterizer: () => ({
                  ...raster,
                  dispose() {},
                  async capture(html) {
                    const image = await raster.capture(html);
                    hash = sha256(nativeImage.createFromBuffer(image).toBitmap());
                    return image;
                  },
                  async captureRaw(html, surfaces) {
                    assert(raster.captureRaw && surfaces?.length);
                    const raw = await raster.captureRaw(html, surfaces);
                    hash = sha256(Buffer.isBuffer(raw) ? raw : raw.bytes);
                    return raw;
                  },
                }),
              },
            );
            assert.match(pipeline, web ? /^webcodecs$/ : /^ffmpeg-raw/);
            assert.equal(hash, expected, name + ' ' + pipeline + ' 与抽帧不同');
          }
          console.info(name, expected);
        });
      }
    } finally {
      fixture.close();
    }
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
