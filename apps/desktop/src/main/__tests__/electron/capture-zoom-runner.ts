import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import { VideoToolSchemas } from '@linetest/contracts';
import { ingestAsset } from '../../domains/media/ingest/asset-ingest.js';
import { JobQueue } from '../../infra/job-queue.js';
import { exportWorkToMp4 } from '../../domains/export/media-exporter.js';
import { coreDomain, unavailableFrames } from '../../infra/ports.js';
import { SessionLog } from '../../domains/work/storage/session-log.js';
import { videoTool } from '../../agent/video-tools/video-tools.js';
import { WorkEditor } from '../../domains/work/editor/work-editor.js';
import { WorkRepository } from '../../domains/work/storage/work-repository.js';

async function run() {
  const ffmpeg = process.env.LINETEST_FFMPEG_PATH;
  assert(ffmpeg);
  const runFfmpeg = (...args: string[]) =>
    execFileSync(ffmpeg, ['-nostdin', '-v', 'error', ...args]);
  const directory = join(process.cwd(), 'work');
  const repo = WorkRepository.create(directory, coreDomain.create('点击推近', '16:9'));
  const editor = new WorkEditor(repo, new SessionLog(repo.index, () => {}), coreDomain, () => {});
  const queue = new JobQueue();
  const signal = new AbortController().signal;
  try {
    const captures = join(directory, 'assets/captures');
    mkdirSync(captures, { recursive: true });
    const file = join(captures, 'window.mp4');
    // 固定白块放在画面左侧，整屏居中缩放会导致白块中心偏离点击点。
    runFfmpeg(
      '-f',
      'lavfi',
      '-i',
      'color=black:duration=3:size=320x180:rate=30,drawbox=x=40:y=60:w=80:h=60:color=white:t=fill',
      '-c:v',
      process.platform === 'win32' ? 'h264_mf' : 'h264_videotoolbox',
      file,
    );
    writeFileSync(
      join(captures, 'window.events.json'),
      JSON.stringify({
        clicks: [{ tick: 78000, x: 0.25, y: 0.5 }],
      }),
    );
    const { asset, commands } = await ingestAsset(directory, repo.work, file, {
      type: 'import_asset',
    });
    editor.command(commands);
    const result = await videoTool({
      editor,
      queue,
      frames: unavailableFrames,
      name: 'propose_timeline_edit',
      input: {
        summary: '录屏演示',
        commands: [
          {
            type: 'add_clip',
            trackId: 'main',
            clip: {
              id: 'demo',
              title: '点击',
              activeTakeId: 'recording',
              range: { startTick: 0, endTick: 120000 },
              takes: [
                {
                  id: 'recording',
                  label: '录屏',
                  payload: {
                    kind: 'media',
                    assetId: asset.id,
                    sourceAudio: { mode: 'off' },
                    sourceRange: { startTick: 60000, endTick: 180000 },
                  },
                },
              ],
            },
          },
        ],
      },
      request: signal,
    });
    const { card, autoZoomClicks } = VideoToolSchemas.propose_timeline_edit.output.parse(result);
    assert.equal(autoZoomClicks, 1);
    assert.equal(repo.work.tracks[0]?.clips.length, 0);
    editor.review(card.cardId, 'accept');
    const output = join(directory, 'exports', 'zoom.mp4');
    await exportWorkToMp4(
      repo.work,
      directory,
      { aspectRatio: '16:9', format: 'mp4', widthPx: 320, heightPx: 180, fps: repo.work.fps },
      { outputPath: output, signal, ffmpegPath: ffmpeg },
    );
    // 点击在取段后第 0.3 秒。第 1 秒处于保持段，第 1.9 秒已回到原始倍率。
    const frames = runFfmpeg(
      '-i',
      output,
      '-vf',
      'crop=320:2:0:90',
      '-pix_fmt',
      'gray',
      '-f',
      'rawvideo',
      '-',
    );
    const widths = [5, 30, 57].map((frame) => {
      const row = frames.subarray(frame * 640, frame * 640 + 320);
      const left = row.findIndex((v) => v > 128);
      const right = row.findLastIndex((v) => v > 128) + 1;
      assert(Math.abs((left + right) / 2 - 80) <= 2);
      return right - left;
    });
    console.info(JSON.stringify({ widths }));
    for (const [index, expected] of [80, 108, 80].entries())
      assert(Math.abs((widths[index] ?? 0) - expected) <= 2);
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
