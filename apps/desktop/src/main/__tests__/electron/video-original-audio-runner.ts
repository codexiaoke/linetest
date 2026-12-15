import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { basename, join } from 'node:path';
import { app } from 'electron';
import { VideoToolSchemas } from '@linetest/contracts';
import { ingestAsset } from '../../domains/media/ingest/asset-ingest.js';
import { JobQueue } from '../../infra/job-queue.js';
import { exportWorkToMp4 } from '../../domains/export/media-exporter.js';
import { coreDomain, unavailableFrames } from '../../infra/ports.js';
import { SessionLog } from '../../domains/work/storage/session-log.js';
import { videoTool } from '../../agent/video-tools/video-tools.js';
import { WorkEditor } from '../../domains/work/editor/work-editor.js';
import { WorkMediaSession } from '../../domains/media/ingest/work-media-session.js';
import { WorkRepository } from '../../domains/work/storage/work-repository.js';

const ffmpeg = process.env.LINETEST_FFMPEG_PATH;
assert(ffmpeg);
const runFfmpeg = (...args: string[]) => execFileSync(ffmpeg, ['-nostdin', '-v', 'error', ...args]);

// 原片 1.2～1.8 秒同时为白场与 1 kHz，前后黑场静音。裁掉首秒后两条边都能检测。
function measure(path: string) {
  const frames = runFfmpeg(
    '-i',
    path,
    '-vf',
    'scale=1:1',
    '-pix_fmt',
    'gray',
    '-f',
    'rawvideo',
    '-',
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
  const firstWhite = frames.findIndex((v) => v > 200);
  const endWhite = frames.findLastIndex((v) => v > 200) + 1;
  assert.equal(firstWhite, 6);
  assert.equal(endWhite, 24);
  // 以约 -36 dBFS 的阈值排除 AAC 边缘噪声，稳态电平只取中间 0.4 秒。
  const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 2);
  const first = samples.findIndex((v) => Math.abs(v) > 512) / 48000;
  const end = (samples.findLastIndex((v) => Math.abs(v) > 512) + 1) / 48000;
  const tone = samples.subarray(14400, 33600);
  const db =
    10 * Math.log10(tone.reduce((sum, sample) => sum + (sample / 32768) ** 2, 0) / tone.length);
  console.info(JSON.stringify({ file: basename(path), first, end, db }));
  assert(Math.abs(first - firstWhite / 30) <= 1 / 30);
  assert(Math.abs(end - endWhite / 30) <= 1 / 30);
  assert(db > -24 && db < -18);
  return db;
}

async function run() {
  assert(ffmpeg);
  const directory = join(process.cwd(), 'work');
  const repo = WorkRepository.create(directory, coreDomain.create('视频原声', '16:9'));
  const editor = new WorkEditor(repo, new SessionLog(repo.index, () => {}), coreDomain, () => {});
  const abort = new AbortController();
  const { signal } = abort;
  const mediaSession = new WorkMediaSession({
    editor,
    signal,
    isActive: () => true,
    broadcast: () => {},
    ffmpegPath: () => ffmpeg,
  });
  const queue = new JobQueue();
  const edit = async (commands: unknown[]) => {
    const result = await videoTool({
      editor,
      queue,
      frames: unavailableFrames,
      name: 'propose_timeline_edit',
      input: { summary: '测试原声', commands },
      request: signal,
      services: { mediaSession, ffmpegPath: ffmpeg },
    });
    const { card, originalAudioWarnings } =
      VideoToolSchemas.propose_timeline_edit.output.parse(result);
    assert.equal(originalAudioWarnings, undefined);
    editor.review(card.cardId, 'accept');
  };
  try {
    const file = join(process.cwd(), 'tone.mp4');
    runFfmpeg(
      '-f',
      'lavfi',
      '-i',
      "color=black:duration=2:size=320x180:rate=30,drawbox=w=iw:h=ih:color=white:t=fill:enable='between(n,36,53)'",
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=1000:sample_rate=48000:duration=0.6',
      '-af',
      'adelay=1200,apad=whole_dur=2',
      '-c:v',
      process.platform === 'win32' ? 'h264_mf' : 'h264_videotoolbox',
      '-c:a',
      'aac',
      file,
    );
    const { asset, commands } = await ingestAsset(directory, repo.work, file, {
      type: 'import_asset',
    });
    editor.command(commands);
    const clipId = 'v';
    const take = { id: 'a', label: '视频', payload: { kind: 'media', assetId: asset.id } };
    await edit([
      {
        type: 'add_clip',
        trackId: 'main',
        clip: {
          id: clipId,
          title: '原片',
          activeTakeId: take.id,
          takes: [take],
          range: { startTick: 0, endTick: 120000 },
        },
      },
    ]);
    await edit([
      { type: 'trim_clip', clipId, range: { startTick: 60000, endTick: 120000 } },
      { type: 'move_clip', clipId, trackId: 'main', startTick: 0 },
    ]);
    const render = async (web: boolean, muted: boolean) => {
      const path = join(
        directory,
        'exports',
        (web ? 'web' : 'ffmpeg') + (muted ? '-off' : '') + '.mp4',
      );
      let pipeline = '';
      await exportWorkToMp4(
        repo.work,
        directory,
        { aspectRatio: '16:9', format: 'mp4', widthPx: 320, heightPx: 180, fps: repo.work.fps },
        {
          outputPath: path,
          signal,
          // 指定不存在的路径，确定性触发宿主的无 FFmpeg 离屏导出分支。
          ffmpegPath: web ? join(directory, 'no-ffmpeg') : ffmpeg,
          onTiming(report) {
            pipeline = report.pipeline;
          },
        },
      );
      assert.match(pipeline, web ? /^webcodecs$/ : /^ffmpeg-/);
      return path;
    };
    const native = measure(await render(false, false));
    const web = measure(await render(true, false));
    assert(Math.abs(native - web) <= 0.5);
    const payload = repo.work.tracks[0]?.clips[0]?.takes[0]?.payload;
    assert(payload?.kind === 'media' && payload.sourceAudio?.mode === 'on');
    await edit([
      {
        type: 'add_take',
        clipId,
        take: { id: 'mute', label: '静音', payload: { ...payload, sourceAudio: { mode: 'off' } } },
      },
      { type: 'switch_take', clipId, takeId: 'mute' },
    ]);
    for (const web of [false, true]) {
      const path = await render(web, true);
      // 可选映射所有音轨，核对帧摘要的流头，静音成片应只有画面。
      const audio = runFfmpeg(
        '-i',
        path,
        '-map',
        '0:a?',
        '-map',
        '0:v:0',
        '-c:v',
        'copy',
        '-f',
        'framemd5',
        '-',
      ).toString();
      assert.doesNotMatch(audio, /#media_type \d+: audio/);
      assert.match(audio, /#media_type \d+: video/);
    }
  } finally {
    abort.abort();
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
