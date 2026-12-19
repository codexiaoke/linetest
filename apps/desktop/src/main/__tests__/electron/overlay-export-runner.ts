import { waitForVideo } from '../fixtures/director-export.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { app, nativeImage } from 'electron';
import { ClipSchema, CONTAINER_TEMPLATE_IDS, type SceneTemplateId } from '@linetest/contracts';
import { containerLayout } from '@linetest/scene-runtime';
import { JobQueue } from '../../infra/job-queue.js';
import { exportWorkToMp4 } from '../../domains/export/media-exporter.js';
import { prepareOffscreenFrames, withRasterizer } from '../../domains/export/offscreen-renderer.js';
import { unavailableFrames } from '../../infra/ports.js';
import { buildSceneTemplate } from '../../domains/templates/stage/scene-templates.js';
import { videoTool } from '../../agent/video-tools/video-tools.js';
import { containerFixture } from '../fixtures/container-fixtures.js';

const preset = {
  widthPx: 960,
  heightPx: 540,
  aspectRatio: '16:9',
  fps: { numerator: 60, denominator: 1 },
  format: 'mp4',
} as const;
const ffmpeg = process.env.LINETEST_FFMPEG_PATH;
assert(ffmpeg);
function decode(path: string, frame: number) {
  assert(ffmpeg);
  return execFileSync(
    ffmpeg,
    [
      '-v',
      'error',
      '-i',
      path,
      '-vf',
      // 按文件里的色彩标记解码，与剪辑软件读取 ProRes 帧头的方式一致。
      `select=eq(n\\,${frame}),scale=in_color_matrix=auto:in_range=auto:flags=accurate_rnd+full_chroma_int,format=bgra`,
      '-frames:v',
      '1',
      '-pix_fmt',
      'bgra',
      '-f',
      'rawvideo',
      '-',
    ],
    { maxBuffer: 4 * 1024 * 1024 },
  );
}

function template(
  directory: string,
  templateId: SceneTemplateId,
  startTick: number,
  endTick: number,
) {
  const { code, defaultProps, meta } = buildSceneTemplate(
    templateId,
    templateId === 'overlay_keyword_pop'
      ? {
          keyword: '海风吹过的夏天',
          kicker: '青岛 · 石老人海滩',
          badge: '01',
          placement: 'top_center',
        }
      : undefined,
  );
  const path = 'scenes/' + templateId + '.ts';
  writeFileSync(join(directory, path), code);
  return ClipSchema.parse({
    id: templateId,
    title: templateId,
    range: { startTick, endTick },
    activeTakeId: 'a',
    takes: [
      {
        id: 'a',
        label: '画面',
        payload: {
          kind: 'custom_scene',
          runtime: meta.runtime,
          path,
          templateId,
          props: defaultProps,
        },
      },
    ],
  });
}

function verifyStreams(path: string) {
  const streams = JSON.parse(
    execFileSync(
      join(dirname(ffmpeg ?? ''), 'ffprobe'),
      ['-v', 'error', '-show_streams', '-of', 'json', path],
      { encoding: 'utf8' },
    ),
  ).streams;
  assert.equal(streams.length, 1);
  const [stream] = streams;
  assert.equal(stream.codec_name, 'prores');
  assert.equal(stream.profile, '4444');
  assert.equal(stream.color_space, 'bt709');
  assert.equal(stream.color_primaries, 'bt709');
  assert.equal(stream.color_transfer, 'bt709');
  assert.match(stream.pix_fmt, /^yuva444p/);
  assert.equal(stream.avg_frame_rate, '24000/1001');
  assert.equal(stream.width, preset.widthPx);
  assert.equal(stream.height, preset.heightPx);
  assert.equal(Number(stream.nb_frames), 29);
}

function verifyEdges(pixels: Buffer, normal: Buffer) {
  const bg = normal.subarray(0, 3);
  assert.deepEqual([...bg], [104, 67, 35]);
  // 用直通颜色乘一次透明度，叠回已知原片。逐个比对所有半透明像素，含描边、阴影和字形边缘。
  // ProRes 是有损 DCT，高对比边缘允许个别像素多 1 级量化误差。
  let solid = 0,
    edges = 0,
    loose = 0,
    worst = 0;
  for (let at = 0; at < pixels.length; at += 4) {
    const a = pixels.readUInt8(at + 3);
    if (!a) continue;
    assert(at < 960 * 4 * 120, '包装外出现主画或字幕');
    if (a === 255) {
      solid++;
      continue;
    }

    edges++;
    for (let channel = 0; channel < 3; channel++) {
      const color = Math.round(
        (a * pixels.readUInt8(at + channel) + (255 - a) * bg.readUInt8(channel)) / 255,
      );
      const d = Math.abs(color - normal.readUInt8(at + channel));
      if (d > 2) loose++;
      worst = Math.max(worst, d);
    }
  }
  console.info({ bg, solid, edges, worst });
  assert(solid > 0 && edges > 0 && worst <= 3 && loose <= edges / 1000);
}

async function exportOverlay(
  fixture: ReturnType<typeof containerFixture>,
  queue: JobQueue,
  includeSubtitles = false,
) {
  const { editor, signal } = fixture;
  const result = await waitForVideo(
    (input) =>
      videoTool({
        editor,
        queue,
        frames: unavailableFrames,
        name: 'export_work',
        input,
        request: signal,
        services: {
          exportWork: exportWorkToMp4,
        },
      }),
    { kind: 'video', layer: 'overlay', preset, includeSubtitles },
  );
  assert('overlay' in result && result.overlay && result.preflight.ok);
  return { overlay: result.overlay, outputPath: result.outputPath };
}

async function run() {
  const image = nativeImage
    .createFromBitmap(Buffer.alloc(160 * 90 * 4, Buffer.from([104, 67, 35, 255])), {
      width: 160,
      height: 90,
    })
    .toPNG();
  const directory = join(process.cwd(), 'work');
  const fixture = containerFixture(directory, [image]);
  const queue = new JobQueue();
  const { repo, signal } = fixture;
  async function render(includeSubtitles?: boolean, opaque = false) {
    const result = await exportOverlay(fixture, queue, includeSubtitles);
    assert.equal(result.overlay.includeSubtitles, !!includeSubtitles);
    assert.equal(result.overlay.estimatedBytes, 9968750);
    if (opaque) assert.match(result.overlay.warnings.join(''), /principle_token_stream.*不透明/);
    else assert.deepEqual(result.overlay.warnings, []);
    return join(directory, result.outputPath);
  }
  try {
    const work = repo.work;
    work.fps = { numerator: 24000, denominator: 1001 };
    work.tracks[0]?.clips.push(template(directory, 'canvas_chapter_title', 60000, 72000));
    work.tracks[1]?.clips.push(template(directory, 'overlay_keyword_pop', 0, 60000));
    work.tracks[3]?.clips.push(
      ClipSchema.parse({
        id: 'speech',
        title: '配音',
        range: { startTick: 0, endTick: 60000 },
        activeTakeId: 'a',
        takes: [
          {
            id: 'a',
            label: '人声',
            payload: { kind: 'narration', text: '沿海岸线，听风看海。', words: [] },
          },
        ],
      }),
    );
    const path = await render();
    assert(path.endsWith('样机-包装层.mov'));
    const sample = process.env.LINETEST_ALPHA_SAMPLE;
    if (sample) copyFileSync(path, join(sample, '海边-包装层.mov'));
    verifyStreams(path);
    const pixels = decode(path, 12);
    assert.equal(pixels.length, 960 * 540 * 4);
    assert.equal(pixels[3], 0);
    assert(decode(path, 26).every((v, i) => i % 4 !== 3 || v === 0));
    const scenes = await prepareOffscreenFrames(work, preset, signal, { directory });
    const normal = await withRasterizer(preset, signal, async (raster) => {
      const { html } = await scenes.at(12, 'export', raster.callPage);
      return nativeImage.createFromBuffer(await raster.capture(html)).toBitmap();
    });
    verifyEdges(pixels, normal);
    const repeated = await render(false);
    assert(repeated.endsWith('样机-包装层-2.mov'));
    assert(readFileSync(path).equals(readFileSync(repeated)));
    const sub = await render(true);
    assert(
      decode(sub, 12)
        .subarray(960 * 4 * 360)
        .some((v, i) => i % 4 === 3 && v > 0),
    );
    if (sample) copyFileSync(sub, join(sample, '海边字幕-包装层.mov'));
    work.tracks[1]?.clips.push(template(directory, 'principle_token_stream', 60000, 72000));
    const opaque = await render(false, true);
    assert.equal(decode(opaque, 26)[3], 255);
  } finally {
    queue.close();
    fixture.close();
  }
  await verifyContainerAlpha(image);
}

async function verifyContainerAlpha(image: Buffer) {
  for (const id of CONTAINER_TEMPLATE_IDS) {
    const layout = containerLayout(id, {});
    const slots = layout['16:9'];
    const split = containerFixture(
      join(process.cwd(), id),
      [image, nativeImage.createFromBuffer(image).resize({ width: 80 }).toPNG()].slice(
        0,
        slots.length,
      ),
    );
    const jobs = new JobQueue();
    try {
      split.positionMedia(layout);
      const { card } = await split.propose(id);
      split.editor.review(card.cardId, 'accept');
      // 分屏与画中画的第二个槽在叠加轨，原图离线也不应阻断预检。
      for (const { clipId } of split.media)
        unlinkSync(join(split.repo.directory, 'assets', clipId + '.png'));
      const result = await exportOverlay(split, jobs);
      const frame = decode(join(split.repo.directory, result.outputPath), 1);
      assert.equal(frame[3], id === 'overlay_picture_in_picture' ? 0 : 255);
      assert(frame.some((v, i) => i % 4 === 3 && v === 255));
      for (const rect of slots) {
        const at =
          Math.round((rect.y + rect.height / 2) * 540) * 960 +
          Math.round((rect.x + rect.width / 2) * 960);
        assert.equal(frame[at * 4 + 3], 0);
      }
    } finally {
      jobs.close();
      split.close();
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
