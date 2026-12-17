import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { TICKS_PER_SECOND, type AssetUnderstanding, type TickRange } from '@linetest/contracts';
import { ANALYSIS_FORMATS } from './asset-analysis-source.js';
import { findVerifiedFfprobe } from '../../../infra/media/ffmpeg-bin.js';
import { ANALYSIS_INPUT_ARGS, runFfmpegProcess } from '../engine/ffmpeg-runner.js';
import type { AssetAnalysisCache } from './asset-analysis-cache.js';

const run = promisify(execFile);

/** 按素材本地时间抽样。长镜头避开两端切点，短镜头沿用中点。 */
export function sampleShotTimestampsSec(shot: TickRange): number[] {
  const duration = shot.endTick - shot.startTick;
  const percentages = duration >= 4 * TICKS_PER_SECOND ? [15, 50, 85] : [50];
  return percentages.map(
    (percent) => (shot.startTick + Math.floor((duration * percent) / 100)) / TICKS_PER_SECOND,
  );
}

/** 分析完成前优先探测真实视频轨；容器时长可能还含有画面结束后的音频。 */
async function sourceDuration(ffmpeg: string, path: string, signal: AbortSignal) {
  const probe = await findVerifiedFfprobe(ffmpeg, signal);
  if (!probe) throw new Error('无法确定素材时长');
  const { stdout } = await run(
    probe.command,
    [
      '-v',
      'error',
      '-protocol_whitelist',
      'file',
      '-format_whitelist',
      ANALYSIS_FORMATS,
      '-select_streams',
      'V:0',
      '-show_entries',
      'stream=duration:format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      path,
    ],
    { signal, killSignal: 'SIGKILL', env: probe.env, windowsHide: true },
  );
  const duration = stdout
    .trim()
    .split(/\s+/)
    .map(Number)
    .find((value) => Number.isFinite(value) && value > 0);
  if (duration === undefined) throw new Error('无法确定素材时长');
  return duration;
}

async function extractSingleSourceFrame(input: {
  ffmpeg: string;
  path: string;
  time: number;
  output: string;
  signal: AbortSignal;
}) {
  const { ffmpeg, path, time, output, signal } = input;
  const tick = Math.floor(time * TICKS_PER_SECOND);
  const seconds = (tick / TICKS_PER_SECOND).toFixed(9);
  let pts: number | undefined;
  let lastFrameEnd: number | undefined;
  const result = await runFfmpegProcess(
    ffmpeg,
    [
      ...ANALYSIS_INPUT_ARGS,
      '-format_whitelist',
      ANALYSIS_FORMATS,
      '-copyts',
      '-start_at_zero',
      '-noaccurate_seek',
      '-ss',
      seconds,
      '-i',
      path,
      '-map',
      '0:V:0',
      '-vf',
      'settb=1/' +
        TICKS_PER_SECOND +
        ',showinfo=checksum=0,fps=' +
        TICKS_PER_SECOND +
        ':start_time=' +
        seconds +
        ':eof_action=pass,trim=end_frame=1,scale=960:960:force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1',
      '-frames:v',
      '1',
      '-fps_mode',
      'passthrough',
      '-q:v',
      '3',
      '-update',
      '1',
      output,
    ],
    {
      signal,
      onStderrLine(line) {
        const match = /^\[Parsed_showinfo_\d+ @ [^\]]+\]\s+n:\s*\d+\s+pts:\s*(-?\d+)/.exec(line);
        if (!match) return;
        const frameTick = Number(match[1]);
        lastFrameEnd = frameTick + Number(/\bduration:\s*(\d+)/.exec(line)?.[1] ?? 1);
        if (pts === undefined || frameTick <= tick) pts = frameTick;
      },
    },
  );
  const beyondLastFrame = time > 0 && (lastFrameEnd === undefined || tick >= lastFrameEnd);
  // 空输出可被 -abort_on 或 JPEG 编码器报告为非零退出；结合画面末端区分越界与解码失败。
  if (
    beyondLastFrame &&
    /No filtered frames for output stream|Output file is empty/i.test(result.stderrTail)
  )
    throw new Error('抽帧时间超出素材画面时长');
  if (result.exitCode !== 0) throw new Error('无法解码所选素材帧');
  const bytes = await readFile(output, { signal }).catch((error: NodeJS.ErrnoException) => {
    // 部分容器只提供音视频总时长。FFmpeg 成功到达 EOF 却没有目标帧，说明时间已越过画面。
    if (error.code === 'ENOENT' && beyondLastFrame) throw new Error('抽帧时间超出素材画面时长');
    throw error;
  });
  if (pts === undefined) throw new Error('无法解码所选素材帧');
  return {
    requestedSec: time,
    ptsSec: pts / TICKS_PER_SECOND,
    image: {
      mimeType: 'image/jpeg' as const,
      data: bytes.toString('base64'),
    },
  };
}

/** 保留源 PTS，从就近关键帧解码，以请求时刻正在显示的帧做采样。返回图片与实际 PTS 一一对应。 */
export async function extractSourceFrames(
  ffmpeg: string,
  path: string,
  times: readonly number[],
  options: { durationTicks?: number | undefined; signal: AbortSignal },
) {
  const { durationTicks, signal } = options;
  const duration =
    durationTicks === undefined
      ? await sourceDuration(ffmpeg, path, signal)
      : durationTicks / TICKS_PER_SECOND;
  if (times.some((time) => time < 0 || time >= duration))
    throw new Error('抽帧时间超出素材画面时长');
  const temp = await mkdtemp(join(tmpdir(), 'linetest-source-frames-'));
  try {
    const frames = [];
    for (const [i, time] of times.entries()) {
      frames.push(
        await extractSingleSourceFrame({
          ffmpeg,
          path,
          time,
          output: join(temp, i + '.jpg'),
          signal,
        }),
      );
    }
    return frames;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

// 随包 LGPL FFmpeg 没有 drawtext。用 3×5 点阵生成数字角标，原片缩放、拼图与 JPEG 编码仍由 FFmpeg 完成。
const digits: Record<string, string> = {
  '0': '111101101101111',
  '1': '010110010010111',
  '2': '111001111100111',
  '3': '111001111001111',
  '4': '101101111001001',
  '5': '111100111001111',
  '6': '111100111101111',
  '7': '111001001001001',
  '8': '111101111101111',
  '9': '111101111001111',
  '#': '101111101111101',
  ':': '000010000010000',
  '.': '000000000000010',
};
function drawGlyph(
  pixels: Buffer,
  width: number,
  origin: { left: number; top: number },
  glyph: string,
): void {
  for (let k = 0; k < glyph.length; k++) {
    if (glyph[k] !== '1') continue;
    const x = origin.left + (k % 3) * 4;
    const y = origin.top + Math.floor(k / 3) * 4;
    for (let row = y; row < y + 4; row++) {
      pixels.fill(255, row * width + x, row * width + x + 4);
    }
  }
}

function labelMask(result: AssetUnderstanding, indices: readonly number[], columns: number) {
  const width = columns * 480,
    height = Math.ceil(indices.length / columns) * 300;
  const pixels = Buffer.alloc(width * height);
  for (const [cell, index] of indices.entries()) {
    const shot = result.shots[index];
    if (!shot) throw new Error('镜头索引无效');
    const start = shot.startTick / TICKS_PER_SECOND;
    const timestamp =
      Math.floor(start / 60) +
      ':' +
      (Math.floor(start) % 60).toString().padStart(2, '0') +
      '.' +
      Math.floor((shot.startTick % TICKS_PER_SECOND) / 60)
        .toString()
        .padStart(3, '0');
    const label = '#' + index + '  ' + timestamp;
    const left = (cell % columns) * 480 + 12,
      top = Math.floor(cell / columns) * 300 + 5;
    for (const [i, c] of [...label].entries()) {
      const glyph = digits[c];
      if (glyph) drawGlyph(pixels, width, { left: left + i * 16, top }, glyph);
    }
  }
  return Buffer.concat([Buffer.from('P5\n' + width + ' ' + height + '\n255\n'), pixels]);
}

/** 最多均匀选取 24 个镜头，含首尾。每格标题显示零基镜头序号与起始分秒。 */
export async function renderAssetContactSheet(
  ffmpeg: string,
  cache: AssetAnalysisCache,
  result: AssetUnderstanding,
  signal: AbortSignal,
) {
  const count = Math.min(24, result.shots.length);
  const indices = Array.from({ length: count }, (_, i) =>
    count === 1 ? 0 : Math.round((i * (result.shots.length - 1)) / (count - 1)),
  );
  const columns = Math.ceil(Math.sqrt(count)),
    rows = Math.ceil(count / columns);
  const temp = await mkdtemp(join(tmpdir(), 'linetest-asset-sheet-'));
  try {
    for (const [i, index] of indices.entries()) {
      signal.throwIfAborted();
      const frame = result.keyframes[index];
      if (!frame) throw new Error('关键帧缺失');
      const bytes = await cache.frame(result.sha256, frame);
      await writeFile(join(temp, 'image-' + i + '.jpg'), bytes, { signal });
    }
    const mask = join(temp, 'labels.pgm'),
      output = join(temp, 'sheet.jpg');
    await writeFile(mask, labelMask(result, indices, columns), { signal });
    const graph =
      '[0:v]scale=480:270:force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1,pad=480:300:(ow-iw)/2:30+(270-ih)/2,tile=' +
      columns +
      'x' +
      rows +
      ':nb_frames=' +
      count +
      ',format=gbrp[tiles];[1:v]format=gbrp[labels];[tiles][labels]blend=all_mode=lighten';
    const rendered = await runFfmpegProcess(
      ffmpeg,
      [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        join(temp, 'image-%d.jpg'),
        '-i',
        mask,
        '-filter_complex',
        graph,
        '-frames:v',
        '1',
        '-q:v',
        '3',
        '-update',
        '1',
        output,
      ],
      { signal },
    );
    if (rendered.exitCode !== 0) throw new Error('关键帧拼图生成失败');
    return {
      contactSheet: {
        mimeType: 'image/jpeg' as const,
        data: (await readFile(output, { signal })).toString('base64'),
      },
      ...(count < result.shots.length && {
        sampling: '共 ' + result.shots.length + ' 个镜头，拼图均匀抽取 ' + count + ' 个（含首尾）',
      }),
    };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
