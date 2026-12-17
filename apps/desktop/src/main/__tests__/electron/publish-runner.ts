import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { app } from 'electron';
import {
  AssetUnderstandingSchema,
  ClipSchema,
  DEFAULT_SPEECH_RECOGNITION_SUMMARY,
  VideoToolSchemas,
} from '@linetest/contracts';
import { AssetAnalysisService } from '../../domains/media/analysis/asset-analysis-service.js';
import { JobQueue } from '../../infra/job-queue.js';
import { exportWorkToMp4 } from '../../domains/export/media-exporter.js';
import { coreDomain, unavailableFrames } from '../../infra/ports.js';
import { sha256 } from '../../infra/media/scene-files.js';
import { SessionLog } from '../../domains/work/storage/session-log.js';
import { videoTool } from '../../agent/video-tools/video-tools.js';
import { readPngSize } from '../../domains/media/ingest/video-frame-extractor.js';
import { WorkEditor } from '../../domains/work/editor/work-editor.js';
import { WorkRepository } from '../../domains/work/storage/work-repository.js';

const ffmpeg = process.env.LINETEST_FFMPEG_PATH;
assert(ffmpeg);
const runFfmpeg = (...args: string[]) =>
  execFileSync(ffmpeg, ['-nostdin', '-v', 'error', ...args], { maxBuffer: 10 * 1024 * 1024 });

// 三镜各一秒。中间用几何日落作为封面夹具，左上太阳对应注入的人脸框。
function videoFixture(file: string) {
  assert(ffmpeg);
  const width = 1920,
    height = 1080;
  const rgb = Buffer.alloc(width * height * 3 * 3);
  for (let row = 0; row < height; row++)
    for (let col = 0; col < width; col++) {
      const x = col / 3,
        y = row / 3;
      const pixel = (row * width + col) * 3;
      rgb[pixel] = 255;
      rgb[2 * width * height * 3 + pixel + 2] = 255;
      const horizon = 221;
      const water = y > horizon;
      const ripple = 8 * Math.sin(y * 3.21 + x * 0.05) + 5 * Math.sin(x * 0.08 - y * 0.3);
      const glow = 1 - Math.min(1, Math.abs(y - horizon) / 240);
      let color = water
        ? [20 + 90 * glow + ripple, 65 + 60 * glow + ripple, 95 + 50 * glow + ripple]
        : [66 + 186 * glow, 110 + 53 * glow, 155 - 46 * glow];
      if (Math.hypot(x - 132, y - 92) < 45) color = [255, 228, 167];
      if (water && Math.abs(x - 132) < 36 + 2 * ripple && ripple > 0) color = [252, 187, 117];
      if (!water && y > 145 + 0.1 * (640 - x) + 25 * Math.sin(x * 0.017) + 8 * Math.sin(x * 0.043))
        color = [58, 74, 104];
      if (!water && y > 161 + x * 0.16 + 10 * Math.sin(x * 0.05)) color = [26, 53, 73];
      rgb.set(color, width * height * 3 + pixel);
    }
  execFileSync(
    ffmpeg,
    [
      '-nostdin',
      '-v',
      'error',
      '-f',
      'rawvideo',
      '-video_size',
      '1920x1080',
      '-pixel_format',
      'rgb24',
      '-framerate',
      '1',
      '-i',
      '-',
      '-vf',
      'fps=30',
      '-pix_fmt',
      'yuv420p',
      '-c:v',
      process.platform === 'win32' ? 'h264_mf' : 'h264_videotoolbox',
      file,
    ],
    { input: rgb },
  );
}

function checkFrames(file: string, red: number, blue: number) {
  const rgb = runFfmpeg('-i', file, '-vf', 'scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-');
  assert.equal(rgb.length, (red + blue) * 3);
  for (let i = 0; i < red + blue; i++)
    assert((rgb[i * 3 + (i < red ? 0 : 2)] ?? 0) > 210, '色块顺序错误：' + i);
  return rgb.length / 3;
}

function measure(file: string) {
  const frames = checkFrames(file, 21, 24);
  const bytes = runFfmpeg(
    '-i',
    file,
    '-map',
    '0:a:0',
    '-ac',
    '1',
    '-ar',
    '48000',
    '-f',
    's16le',
    '-',
  );
  const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2);
  const slice = (start: number, end: number) =>
    pcm.subarray(Math.round(start * 48000), Math.round(end * 48000));
  const peak = (samples: Int16Array) =>
    samples.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);
  const pitch = (samples: Int16Array) =>
    (samples.reduce((n, v, i) => n + Number(v >= 0 && (samples[i - 1] ?? 0) < 0), 0) * 48000) /
    samples.length;
  const first = slice(0.1, 0.5),
    last = slice(0.9, 1.3);
  // AAC 可能在容器末尾补静音，核对首末有效采样和中间拼接点，另限制尾垫时长。
  const onset = pcm.findIndex((v) => Math.abs(v) > 400) / 48000;
  const lastSignal = pcm.findLastIndex((v) => Math.abs(v) > 400) / 48000;
  assert(onset >= 0 && onset < 0.002 && Math.abs(lastSignal - 1.5) < 0.002);
  assert(Math.abs(pcm.length / 48000 - 1.5) < 0.04);
  assert(Math.abs(pitch(first) - 440) < 4 && Math.abs(pitch(last) - 880) < 4);
  const joint = peak(slice(0.68, 0.72));
  const level = Math.min(peak(first), peak(last));
  assert(level > 2500 && joint < level * 0.5);
  console.info({
    file: basename(file),
    frames,
    audioSec: pcm.length / 48000,
    onset,
    lastSignal,
    frequencies: [pitch(first), pitch(last)],
    joint,
    level,
  });
}

async function run() {
  assert(ffmpeg);
  const directory = join(process.cwd(), 'work');
  const repo = WorkRepository.create(directory, coreDomain.create('海上落日', '16:9'));
  const editor = new WorkEditor(repo, new SessionLog(repo.index, () => {}), coreDomain, () => {});
  const queue = new JobQueue();
  const abort = new AbortController();
  const { signal } = abort;
  const analysis = new AssetAnalysisService({
    directory,
    signal,
    mediaSession: {
      async verifyAssetIdentity() {
        throw new Error('不启动后台分析');
      },
    },
    ffmpegPath: () => ffmpeg,
    waitForProxies: async () => {},
    changed: () => {},
    dictionary: () => [],
    recognition: {
      summary: DEFAULT_SPEECH_RECOGNITION_SUMMARY,
      async transcribe() {
        throw new Error('不启动识别');
      },
    },
  });
  try {
    if (process.env.LINETEST_TEST_DUCKING === '1') return await checkDucking(directory);
    const understanding = prepareMedia(editor, directory);
    analysis.understanding = (id) => (id === 'video' ? understanding : undefined);
    const before = repo.work;
    const edit = VideoToolSchemas.edit_timeline.output.parse(
      await videoTool({
        editor,
        queue,
        frames: unavailableFrames,
        name: 'edit_timeline',
        input: {
          summary: '剪辑',
          commands: [
            {
              type: 'set_cut',
              cut: {
                id: 'highlights',
                title: '精华',
                segments: [
                  { startTick: 12000, endTick: 54000 },
                  { startTick: 126000, endTick: 174000 },
                ],
              },
            },
          ],
        },
        request: signal,
      }),
    );
    assert('card' in edit);
    const { card } = edit;
    const preview = VideoToolSchemas.preview_canvas.output.parse(
      await videoTool({
        editor,
        queue,
        frames: unavailableFrames,
        name: 'preview_canvas',
        input: {
          video: true,
          cardId: card.cardId,
          cutId: 'highlights',
          rangeSec: [0.5, 1],
          fps: 30,
          maxEdge: 320,
          includeAudio: true,
        },
        request: signal,
        services: {
          exportWork: (work, dir, preset, options) =>
            exportWorkToMp4(work, dir, preset, { ...options, ffmpegPath: ffmpeg }),
        },
      }),
    );
    assert('hasAudio' in preview && preview.hasAudio);
    checkFrames(join(directory, preview.previewPath), 6, 9);
    assert.deepEqual(repo.work, before);
    editor.review(card.cardId, 'accept');
    assert.deepEqual(repo.work.tracks, before.tracks);
    const deliver = (input: object, web = false) =>
      videoTool({
        editor,
        queue,
        frames: unavailableFrames,
        name: 'export_work',
        input,
        request: signal,
        services: {
          analysis,
          ffmpegPath: ffmpeg,
          exportWork: (work, dir, preset, options) =>
            exportWorkToMp4(work, dir, preset, {
              ...options,
              ffmpegPath: web ? join(directory, 'missing') : ffmpeg,
              onTiming: (report) => assert.match(report.pipeline, web ? /^webcodecs$/ : /^ffmpeg-/),
            }),
        },
      });
    const files = () => readdirSync(join(directory, 'exports'));
    const prior = files();
    const suggestions = VideoToolSchemas.export_work.output.parse(await deliver({ kind: 'cover' }));
    assert('candidates' in suggestions);
    assert.equal(suggestions.candidates.length, 3);
    assert.deepEqual(suggestions.candidates[0], {
      atSec: 1.5,
      reason: '画质良好、有人脸、有标题留白',
    });
    assert.deepEqual(files(), prior);
    const request = {
      kind: 'cover',
      atSec: 1.5,
      aspectRatios: ['16:9', '9:16'],
      title: '追一场海上落日',
      subtitle: '沿着海岸线，等天色慢下来',
    };
    const covers = VideoToolSchemas.export_work.output.parse(await deliver(request));
    assert('outputPaths' in covers);
    assert.deepEqual(covers.outputPaths, [
      'exports/海上落日-封面-16x9.png',
      'exports/海上落日-封面-9x16.png',
    ]);
    for (const [i, relative] of covers.outputPaths.entries()) {
      const path = join(directory, relative);
      assert.deepEqual(readPngSize(readFileSync(path)), {
        widthPx: i ? 1080 : 1920,
        heightPx: i ? 1920 : 1080,
      });
      const rgb = runFfmpeg('-i', path, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-');
      const pixel = i ? (781 * 1080 + 223) * 3 : (276 * 1920 + 396) * 3;
      assert((rgb[pixel] ?? 0) > 225 && (rgb[pixel + 1] ?? 0) > 195, '标题遮住人脸');
      // 检测主题强调色横线，避免“根本未画标题”也通过人脸检查。
      const accent = rgb.indexOf(Buffer.from(repo.work.visualTheme.accent.slice(1), 'hex'));
      assert(accent >= 0);
      if (!i) assert(Math.floor(accent / 3) % 1920 > 540, '横版标题应位于人脸右侧');
    }
    assert.deepEqual(await deliver({ ...request, aspectRatios: ['16:9'] }), {
      outputPaths: ['exports/海上落日-封面-16x9-2.png'],
    });
    const video = async (cutId: string, web: boolean, outputPath?: string) => {
      const result = VideoToolSchemas.export_work.output.parse(
        await deliver(
          {
            kind: 'video',
            cutId,
            preset: {
              aspectRatio: '16:9',
              format: 'mp4',
              widthPx: 320,
              heightPx: 180,
              fps: repo.work.fps,
            },
            outputPath,
          },
          web,
        ),
      );
      assert('preflight' in result);
      return result.outputPath;
    };
    for (const web of [false, true]) {
      const file = await video('highlights', web, web ? 'web.mp4' : 'ffmpeg.mp4');
      measure(join(directory, file));
    }
    // 两个标题清洗后相同。经两条真实编码链路发布，核验回执和首个文件的内容。
    const outputs = [];
    for (const [id, title, startTick] of [
      ['red', '版本/A', 0],
      ['blue', '版本:A', 120000],
    ] as const) {
      editor.command([
        {
          type: 'set_cut',
          cut: {
            id,
            title,
            segments: [{ startTick, endTick: startTick + 6000 }],
          },
        },
      ]);
      outputs.push(await video(id, id === 'blue'));
    }
    const [red, blue] = outputs;
    assert(red && blue);
    assert.deepEqual(outputs, ['exports/海上落日-版本 A.mp4', 'exports/海上落日-版本 A (2).mp4']);
    checkFrames(join(directory, red), 3, 0);
    checkFrames(join(directory, blue), 0, 3);
    assert.equal(await video('blue', false, red), red);
    checkFrames(join(directory, red), 0, 3);
  } finally {
    abort.abort();
    await analysis.settled();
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
    (err) => {
      console.error(err);
      app.exit(1);
    },
  );

function prepareMedia(editor: WorkEditor, directory: string) {
  const video = join(directory, 'assets/sky.mp4');
  const wav = join(directory, 'assets/tone.wav');
  videoFixture(video);
  runFfmpeg(
    ...[440, 660, 880].flatMap((f) => [
      '-f',
      'lavfi',
      '-i',
      'sine=sample_rate=48000:duration=1:frequency=' + f,
    ]),
    '-filter_complex',
    '[0][1][2]concat=n=3:v=0:a=1',
    '-c:a',
    'pcm_s16le',
    wav,
  );
  for (const [file, kind] of [
    [video, 'video'],
    [wav, 'audio'],
  ] as const) {
    editor.command([
      {
        type: 'register_asset',
        asset: {
          id: kind,
          kind,
          location: { kind: 'archived', path: 'assets/' + basename(file) },
          durationTicks: 180000,
          sha256: sha256(readFileSync(file)),
          licenseStatus: 'owned',
        },
      },
      {
        type: 'add_clip',
        trackId: kind === 'video' ? 'main' : 'audio',
        clip: ClipSchema.parse({
          id: kind,
          title: kind,
          range: { startTick: 0, endTick: 180000 },
          activeTakeId: 'a',
          takes: [
            {
              id: 'a',
              label: '原片',
              payload: {
                kind: 'media',
                assetId: kind,
                stream: kind === 'video' ? 'visual' : 'audio',
              },
            },
          ],
        }),
      },
    ]);
  }
  const digest = sha256(readFileSync(video));
  const face = { x: 0.13, y: 0.12, width: 0.15, height: 0.27, confidence: 0.99 };
  return AssetUnderstandingSchema.parse({
    sha256: digest,
    kind: 'video',
    analyzerRevision: 1,
    durationTicks: 180000,
    analyzedAt: '2026-01-01T00:00:00Z',
    audio: { hasAudio: false },
    transcript: { status: 'no_audio' },
    shots: [0, 1, 2].map((index) => ({
      index,
      startTick: index * 60000,
      endTick: (index + 1) * 60000,
      score: 0,
      ...(index === 1 && {
        quality: {
          grade: 'good',
          issues: [],
          sampleCount: 10,
          laplacianVariance: 100,
          meanLuma: 100,
          shadowClipRatio: 0,
          highlightClipRatio: 0,
          shakePx: 0,
        },
        composition: {
          faces: [face],
          faceCount: 1,
          subjects: [{ ...face, category: 'person' }],
          text: [],
          emptyArea: { x: 0.4, y: 0.1, width: 0.6, height: 0.4 },
        },
      }),
    })),
    keyframes: [0, 1, 2].map((shotIndex) => ({
      shotIndex,
      tick: shotIndex * 60000 + 30000,
      file: 'keyframes/shot-' + String(shotIndex).padStart(4, '0') + '.jpg',
      sha256: digest,
    })),
  });
}

// 无登记时长的 0.5 秒人声挂在 2 秒片段上。人声用静音采样，解码成片后单独量底乐。
async function checkDucking(directory: string) {
  assert(ffmpeg);
  const work = coreDomain.create('闪避', '16:9');
  for (const [id, duration, frequency] of [
    ['voice', 0.5, 0],
    ['audio', 2, 440],
  ] as const) {
    const path = 'assets/' + id + '.wav';
    runFfmpeg(
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=' + frequency + ':sample_rate=48000:duration=' + duration,
      '-c:a',
      'pcm_s16le',
      join(directory, path),
    );
    work.assets.push({
      id,
      kind: 'audio',
      location: { kind: 'archived', path },
      sha256: sha256(readFileSync(join(directory, path))),
      licenseStatus: 'owned',
    });
    const payload =
      id === 'voice'
        ? { kind: 'narration', text: '', words: [], assetId: id }
        : { kind: 'media', stream: 'audio', assetId: id };
    work.tracks
      .find((t) => t.kind === id)
      ?.clips.push(
        ClipSchema.parse({
          id,
          title: id,
          range: { startTick: 0, endTick: 120000 },
          activeTakeId: 'a',
          takes: [{ id: 'a', label: id, payload }],
        }),
      );
  }
  work.cuts = [{ id: 'all', title: '完整取段', segments: [{ startTick: 0, endTick: 120000 }] }];
  const differences: Record<string, number> = {};
  for (const web of [false, true]) {
    const ffmpegPath = web ? join(directory, 'missing') : ffmpeg;
    async function render(cut: boolean, preview: boolean) {
      const path = join(directory, 'mix.mp4');
      await exportWorkToMp4(
        work,
        directory,
        {
          aspectRatio: '16:9',
          widthPx: 320,
          heightPx: 180,
          format: 'mp4',
          fps: { numerator: 10, denominator: 1 },
        },
        {
          outputPath: path,
          signal: new AbortController().signal,
          ffmpegPath,
          ...(cut && { cutId: 'all' }),
          ...(preview && { clipWindow: { startFrame: 5, endFrame: 15 } }),
        },
      );
      const pcm = runFfmpeg(
        '-i',
        path,
        '-map',
        '0:a:0',
        '-ac',
        '1',
        '-ar',
        '48000',
        '-f',
        's16le',
        '-',
      );
      return (from: number, to: number) => {
        let energy = 0;
        for (let i = from; i < to; i++) energy += pcm.readInt16LE(i * 2) ** 2;
        return 10 * Math.log10(energy / (to - from));
      };
    }
    const full = await render(false, false);
    const cut = await render(true, false);
    const name = web ? 'WebCodecs' : 'FFmpeg';
    differences[name + ' 1–1.5s'] = cut(48000, 72000) - full(48000, 72000);
    assert(full(48000, 72000) - full(4800, 19200) > 8);
    for (const useCut of [false, true]) {
      const preview = await render(useCut, true);
      differences[name + (useCut ? ' 精华版' : ' 普通') + ' 0.51–0.56s'] =
        preview(480, 2880) - full(24480, 26880);
    }
  }
  console.info(differences);
  assert(
    Object.values(differences).every((db) => Math.abs(db) <= 1),
    JSON.stringify(differences),
  );
}
