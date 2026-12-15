import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import { AssetAnalysisService } from '../../domains/media/analysis/asset-analysis-service.js';
import {
  DEFAULT_SPEECH_RECOGNITION_SUMMARY,
  type NormalizedRect,
  type ShotComposition,
} from '@linetest/contracts';
import { readCompositionAssets } from '../../domains/media/engine/composition-assets.js';
import {
  extractShotKeyframes,
  extractCompositionFrame,
  parseJpegDimensions,
} from '../../domains/media/engine/keyframe-extractor.js';
import { analyzeShotComposition } from '../../domains/media/engine/shot-composition.js';
import { detectShots } from '../../domains/media/engine/shot-detection.js';
import { withRasterizer } from '../../domains/export/offscreen-renderer.js';

function covers(box: NormalizedRect, x: number, y: number) {
  return box.x <= x && x < box.x + box.width && box.y <= y && y < box.y + box.height;
}
function countSmallText(result: ShotComposition) {
  return [
    [275, 792],
    [825, 792],
    [255, 922],
    [730, 922],
  ].filter(([x = 0, y = 0]) => result.text.some((b) => covers(b, x / 1920, y / 1080))).length;
}

async function run() {
  const {
    LINETEST_FFMPEG_PATH: ffmpeg,
    LT_TEST_RESOURCES: resources,
    LT_TEST_SAMPLE: sample,
  } = process.env;
  assert(ffmpeg && resources && sample);
  // 测试入口位于独占临时目录，只挂载随包资源，绝不访问真实作品。
  assert(app.getAppPath().startsWith(process.cwd()));
  symlinkSync(resources, join(app.getAppPath(), 'resources'), 'junction');
  const signal = new AbortController().signal;
  const models = await readCompositionAssets(join(resources, 'composition'));
  // 合成图为 1920×1080，含 24px 中英文、短时间码与两份不同比例的 NASA 公有领域照片。
  // 照片来源 https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.astronaut
  await withRasterizer(
    { widthPx: 320, heightPx: 180, aspectRatio: '16:9' },
    signal,
    async ({ callPage }) => {
      assert(callPage);
      await callPage('loadCompositionModels', models);
      // 无损封装为一秒视频，两个尺度均走生产环境的镜头中点取帧。
      const clip = join(process.cwd(), 'sample.mov');
      execFileSync(ffmpeg, [
        '-v',
        'error',
        '-loop',
        '1',
        '-i',
        sample,
        '-t',
        '1',
        '-c:v',
        'copy',
        clip,
      ]);
      const shot = { index: 0, startTick: 0, endTick: 60000, score: 0 };
      const [preview] = await extractShotKeyframes(ffmpeg, clip, [shot], {
        outputDir: process.cwd(),
        signal,
      });
      assert(preview);
      const frame = await extractCompositionFrame(ffmpeg, clip, shot, signal);
      assert.deepEqual(frame, await extractCompositionFrame(ffmpeg, clip, shot, signal));
      for (const [width, jpeg] of [
        [320, readFileSync(preview.path)],
        [960, frame],
      ] as const) {
        assert.equal(parseJpegDimensions(jpeg).widthPx, width);
        const first: ShotComposition = await callPage('detectComposition', jpeg);
        const start = performance.now();
        for (let i = 0; i < 3; i++)
          assert.equal(
            JSON.stringify(await callPage('detectComposition', jpeg)),
            JSON.stringify(first),
          );
        const smallFace = first.faces.some((b) => covers(b, 0.126, 0.18));
        console.info({
          width,
          smallFace,
          smallText: countSmallText(first),
          ms: (performance.now() - start) / 3,
        });
        if (width === 960) {
          assert(smallFace);
          assert(first.faces.some((b) => covers(b, 0.75, 0.38)));
          assert(first.subjects.some((b) => b.category === 'person' && covers(b, 0.75, 0.46)));
          assert(first.text.some((b) => covers(b, 0.15, 0.58)));
          assert.equal(countSmallText(first), 4);
        }
      }
    },
  );
  const benchmark = process.env.LT_COMPOSITION_BENCH === '1';
  const path = join(process.cwd(), 'sample.mp4');
  const source = benchmark
    ? "testsrc2=size=1920x1080:rate=30:duration=60,drawbox=w=iw:h=ih:color=white:t=fill:enable='lt(mod(t,10),5)'"
    : 'color=white:size=1920x1080:rate=10:duration=1';
  execFileSync(ffmpeg, [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    source,
    '-c:v',
    'mpeg4',
    '-q:v',
    '4',
    path,
  ]);
  const shots = await detectShots(ffmpeg, path, { signal });
  const start = performance.now();
  const results = await analyzeShotComposition(ffmpeg, path, shots, {
    signal,
    onProgress: () => {},
  });
  console.info({ shots: shots.length, compositionMs: performance.now() - start });
  assert.deepEqual(results[0], {
    faceCount: 0,
    faces: [],
    subjects: [],
    text: [],
    emptyArea: { x: 0, y: 0, width: 1, height: 1 },
  });
  if (!benchmark) await checkService(ffmpeg, path, results[0]);
}

// 通过正式登记队列复查另一离屏实例的结果，确保缓存与抽屉投影在宿主校验后仍然一致。
async function checkService(ffmpeg: string, path: string, expected: ShotComposition | undefined) {
  const sha = () => createHash('sha256').update(readFileSync(path)).digest('hex');
  const abort = new AbortController();
  const service = new AssetAnalysisService({
    directory: process.cwd(),
    signal: abort.signal,
    ffmpegPath: () => ffmpeg,
    recognition: {
      summary: DEFAULT_SPEECH_RECOGNITION_SUMMARY,
      async transcribe() {
        throw new Error('无音轨不得转写');
      },
    },
    mediaSession: {
      async verifyAssetIdentity(asset) {
        return sha() === asset.sha256 ? 'verified' : 'mismatch';
      },
    },
    dictionary: () => [],
    waitForProxies: async () => {},
    changed: () => {},
  });
  try {
    service.reconcile([
      {
        id: 'test',
        kind: 'video',
        sha256: sha(),
        location: { kind: 'external', path },
        licenseStatus: 'owned',
      },
    ]);
    await service.settled();
    assert.equal(service.status('test')?.error, undefined);
    const detail = await service.readDetail('test', true);
    assert(detail.shots[0]?.jpeg);
    assert.deepEqual(detail.shots[0].composition, expected);
  } finally {
    abort.abort();
    await service.settled();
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
