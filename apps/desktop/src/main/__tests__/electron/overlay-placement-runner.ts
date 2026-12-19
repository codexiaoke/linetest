import { waitForVideo } from '../fixtures/director-export.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { app } from 'electron';
import {
  VideoToolSchemas,
  ClipSchema,
  DEFAULT_SPEECH_RECOGNITION_SUMMARY,
} from '@linetest/contracts';
import {
  AssetAnalysisCache,
  ANALYZER_REVISION,
} from '../../domains/media/analysis/asset-analysis-cache.js';
import { AssetAnalysisService } from '../../domains/media/analysis/asset-analysis-service.js';
import { JobQueue } from '../../infra/job-queue.js';
import { extractShotKeyframes } from '../../domains/media/engine/keyframe-extractor.js';
import { COMPOSITION_REVISION } from '../../domains/media/engine/shot-composition.js';
import { analyzeShotQuality, QUALITY_REVISION } from '../../domains/media/engine/shot-quality.js';
import { exportWorkToMp4 } from '../../domains/export/media-exporter.js';
import { OffscreenFrameInspector } from '../../domains/export/offscreen-renderer.js';
import { coreDomain } from '../../infra/ports.js';
import { sha256 } from '../../infra/media/scene-files.js';
import { SessionLog } from '../../domains/work/storage/session-log.js';
import { videoTool } from '../../agent/video-tools/video-tools.js';
import { WorkEditor } from '../../domains/work/editor/work-editor.js';
import { WorkMediaSession } from '../../domains/media/ingest/work-media-session.js';
import { WorkRepository } from '../../domains/work/storage/work-repository.js';

const range = { startTick: 0, endTick: 60000 };
async function inject(directory: string, ffmpeg: string, signal: AbortSignal) {
  const path = join(directory, 'assets/shot.mp4');
  execFileSync(ffmpeg, [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=white:size=640x360:rate=30:duration=1,drawbox=x=454:y=26:w=64:h=16:color=yellow:t=fill',
    '-c:v',
    'mpeg4',
    path,
  ]);
  const digest = sha256(readFileSync(path));
  const cache = new AssetAnalysisCache(directory);
  const staging = await cache.stage();
  const shot = { index: 0, score: 0, ...range };
  const frames = await extractShotKeyframes(ffmpeg, path, [shot], { outputDir: staging, signal });
  const [quality] = await analyzeShotQuality(ffmpeg, path, [shot], signal);
  assert(frames[0] && quality);
  // 只替换检测输出，原片身份、JPEG、镜头缓存版本和制作链路全部走正常入口。
  const box = { x: 0.71, y: 0.074, width: 0.1, height: 0.04, confidence: 0.99 };
  await cache.publish(
    staging,
    {
      analyzerRevision: ANALYZER_REVISION,
      compositionRevision: COMPOSITION_REVISION,
      qualityRevision: QUALITY_REVISION,
      sha256: digest,
      kind: 'video',
      durationTicks: range.endTick,
      audio: { hasAudio: false },
      transcript: { status: 'no_audio' },
      analyzedAt: '2026-01-01T00:00:00Z',
      keyframes: await cache.describeFrames(frames, signal),
      shots: [
        {
          ...shot,
          quality,
          composition: {
            faceCount: 1,
            faces: [box],
            subjects: [{ ...box, category: 'person' }],
            text: [box],
            emptyArea: null,
          },
        },
      ],
    },
    dirname(frames[0].path),
    signal,
  );
  return digest;
}

async function run() {
  const ffmpeg = process.env.LINETEST_FFMPEG_PATH;
  assert(ffmpeg);
  const directory = join(process.cwd(), 'work');
  const repo = WorkRepository.create(directory, coreDomain.create('避让测试', '16:9'));
  const editor = new WorkEditor(repo, new SessionLog(repo.index, () => {}), coreDomain, () => {});
  const queue = new JobQueue();
  const inspector = new OffscreenFrameInspector();
  const abort = new AbortController();
  const { signal } = abort;
  const mediaSession = new WorkMediaSession({
    editor,
    signal,
    isActive: () => true,
    broadcast: () => {},
    ffmpegPath: () => ffmpeg,
  });
  const analysis = new AssetAnalysisService({
    directory,
    signal,
    mediaSession,
    ffmpegPath: () => ffmpeg,
    waitForProxies: async () => {},
    changed: () => {},
    dictionary: () => [],
    recognition: {
      summary: DEFAULT_SPEECH_RECOGNITION_SUMMARY,
      async transcribe() {
        throw new Error('静音测试不转写');
      },
    },
  });
  try {
    const digest = await inject(directory, ffmpeg, signal);
    editor.command([
      {
        type: 'register_asset',
        asset: {
          id: 'source',
          kind: 'video',
          licenseStatus: 'owned',
          durationTicks: range.endTick,
          sha256: digest,
          location: { kind: 'archived', path: 'assets/shot.mp4' },
        },
      },
      {
        type: 'add_clip',
        trackId: 'main',
        clip: ClipSchema.parse({
          id: 'take',
          title: '原片',
          range,
          activeTakeId: 'a',
          takes: [{ id: 'a', label: '原片', payload: { kind: 'media', assetId: 'source' } }],
        }),
      },
    ]);
    analysis.reconcile(repo.work.assets);
    await analysis.settled();
    assert.equal(analysis.understanding('source')?.shots[0]?.composition?.faceCount, 1);
    const call = (name: 'write_scene' | 'preview_canvas' | 'export_work', input: unknown) =>
      videoTool({
        editor,
        queue,
        frames: inspector,
        name,
        input,
        request: signal,
        services: {
          analysis,
          exportWork: exportWorkToMp4,
        },
      });
    for (const fixed of [true, false]) {
      const result = VideoToolSchemas.write_scene.output.parse(
        await call('write_scene', {
          templateId: 'overlay_keyword_pop',
          track: 'overlay',
          atSec: 0,
          durationSec: range.endTick / 60000,
          summary: '加关键词',
          title: '重点',
          props: { keyword: '慢一点', ...(fixed && { placement: 'top_right' }) },
        }),
      );
      const { cardId } = result.card;
      const added = result.card.commands.find((c) => c.type === 'add_clip');
      const payload = added?.clip.takes[0]?.payload;
      assert(payload?.kind === 'custom_scene');
      assert.equal(payload.props?.placement, fixed ? 'top_right' : 'top_left');
      const preview = VideoToolSchemas.preview_canvas.output.parse(
        await call('preview_canvas', { cardId, aspectRatio: '16:9', atSec: [0.5] }),
      );
      assert('frames' in preview);
      const { frames } = preview;
      assert.deepEqual(
        frames[0]?.issues.map((i) => i.kind),
        fixed ? ['face_occluded', 'subject_occluded', 'text_occluded'] : [],
      );
      if (fixed) assert.equal(frames[0]?.issues[0]?.message, '「重点」挡住了画面里的人脸（F15）');
      editor.review(cardId, fixed ? 'reject' : 'accept');
    }
    const output = await waitForVideo((input) => call('export_work', input), {
      kind: 'video',
      preset: {
        aspectRatio: '16:9',
        widthPx: 640,
        heightPx: 360,
        fps: repo.work.fps,
        format: 'mp4',
      },
    });
    assert('preflight' in output);
    assert.deepEqual(output.preflight.issues, []);
    const pixels = execFileSync(ffmpeg, [
      '-nostdin',
      '-v',
      'error',
      '-ss',
      '0.5',
      '-i',
      join(directory, output.outputPath),
      '-frames:v',
      '1',
      '-pix_fmt',
      'gray',
      '-f',
      'rawvideo',
      '-',
    ]);
    assert.equal(pixels.length, 640 * 360);
    // 取卡片右半（避开字形）和原片黄色标记区，分别检查底板变暗、原片仍亮。
    const mean = (x: number) => {
      let sum = 0;
      for (let y = 28; y < 41; y++)
        for (let dx = 0; dx < 36; dx++) sum += pixels[y * 640 + x + dx] ?? 0;
      return sum / (13 * 36);
    };
    const left = mean(140),
      right = mean(460);
    console.info({ left, right });
    assert(left < 100 && right > 190);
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
