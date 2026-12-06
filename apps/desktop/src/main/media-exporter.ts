import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, delimiter, dirname, extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { shellPath } from 'shell-path';
import {
  NARRATION_DUCKING,
  narrationDuckWindows,
  TICKS_PER_SECOND,
  type ExportPreset,
  type WorkDocument,
} from '@linetest/contracts';
import type { PreparedWorkScenes } from '@linetest/scene-runtime';
import type { AudioMixClip } from '../offscreen/protocol.js';
import { safeExportTitle } from './export-path.js';
import { verifyFfmpegLicenseBanner } from './ffmpeg-license.js';
import { workPath } from './acp-policy.js';
import {
  prepareOffscreenFrames,
  withRasterizer,
  type FrameRasterizer,
  type RasterizerFactory,
} from './offscreen-renderer.js';

export { verifyFfmpegLicenseBanner } from './ffmpeg-license.js';

const run = promisify(execFile);

async function findFfmpeg(explicitPath: string | undefined, signal: AbortSignal) {
  const command = explicitPath ?? process.env.LINETEST_FFMPEG_PATH ?? 'ffmpeg';
  async function probe(env: NodeJS.ProcessEnv) {
    try {
      const { stdout, stderr } = await run(command, ['-version'], {
        env,
        signal,
        timeout: 10_000,
        killSignal: 'SIGKILL',
      });
      verifyFfmpegLicenseBanner(stdout + '\n' + stderr);
      return { command, env };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
      throw error;
    }
  }
  const found = await probe(process.env);
  if (found || command !== 'ffmpeg') return found;
  const loginPath = await shellPath().catch(() => '');
  signal.throwIfAborted();
  if (loginPath && loginPath !== process.env.PATH)
    return probe({
      ...process.env,
      PATH: [process.env.PATH, loginPath].filter(Boolean).join(delimiter),
    });
}
type Ffmpeg = NonNullable<Awaited<ReturnType<typeof findFfmpeg>>>;
type Scenes = Awaited<ReturnType<typeof prepareOffscreenFrames>>;
type AudioInput = AudioMixClip & { path: string };

/** 两种编码器消费同一套已解析的取段、延迟和增益窗口，缺失的已采用音频必须报错。 */
function audioInputs(
  work: WorkDocument,
  prepared: PreparedWorkScenes,
  directory: string,
): AudioInput[] {
  const inputs: (AudioInput & { trackKind: 'voice' | 'audio' })[] = [];
  for (const clip of prepared.clips) {
    if (clip.trackKind !== 'voice' && clip.trackKind !== 'audio') continue;
    const p = clip.payload;
    if ((p.kind !== 'media' && p.kind !== 'narration') || !p.assetId) continue;
    const asset = work.assets.find((entry) => entry.id === p.assetId);
    if (!asset) throw new Error('音频素材未登记：' + p.assetId);
    // 音轨上若误放非音频素材（如无声录屏或图片），不送入音频混音滤镜图。
    if (asset.kind !== 'audio') continue;
    const path =
      asset.location.kind === 'archived'
        ? workPath(directory, asset.location.path)
        : asset.location.path;
    if (!statSync(path, { throwIfNoEntry: false })?.isFile())
      throw new Error('音频文件不可用：' + path);
    if (
      p.kind === 'media' &&
      p.playback &&
      (p.playback.mode !== 'play' ||
        p.playback.speed !== 1 ||
        p.playback.reverse ||
        p.playback.loop)
    )
      throw new Error('当前音轨导出仅支持正向原速取段：' + clip.title);
    const { startTick, endTick } = clip.timing.range;
    const durationSeconds = (endTick - startTick) / TICKS_PER_SECOND;
    const range = p.kind === 'media' ? p.sourceRange : undefined;
    const sourceStart = range?.startTick ?? 0;
    const sourceEnd = Math.min(
      range?.endTick ?? sourceStart + endTick - startTick,
      asset.durationTicks ?? Infinity,
    );
    if (sourceEnd <= sourceStart) continue;
    inputs.push({
      trackKind: clip.trackKind,
      path,
      startSeconds: startTick / TICKS_PER_SECOND,
      durationSeconds,
      sourceStartSeconds: sourceStart / TICKS_PER_SECOND,
      sourceDurationSeconds: (sourceEnd - sourceStart) / TICKS_PER_SECOND,
      gains: clip.effects.flatMap((effect) => {
        const start = Math.max(startTick, effect.startTick),
          end = Math.min(endTick, effect.endTick);
        return effect.effect.kind === 'gain' && start < end
          ? [
              {
                startSeconds: (start - startTick) / TICKS_PER_SECOND,
                endSeconds: (end - startTick) / TICKS_PER_SECOND,
                gainDb: effect.effect.gainDb,
              },
            ]
          : [];
      }),
    });
  }
  const windows = narrationDuckWindows(
    inputs
      .filter((i) => i.trackKind === 'voice')
      .map((i) => ({
        startSeconds: i.startSeconds,
        endSeconds: i.startSeconds + Math.min(i.durationSeconds, i.sourceDurationSeconds),
      })),
  );
  return inputs.map(({ trackKind, ...clip }) =>
    trackKind === 'voice'
      ? clip
      : {
          ...clip,
          duckWindows: windows.filter(
            (w) =>
              w.startSeconds < clip.startSeconds + clip.durationSeconds &&
              w.endSeconds + NARRATION_DUCKING.releaseSeconds > clip.startSeconds,
          ),
        },
  );
}

function audioArgs(inputs: AudioInput[]) {
  if (!inputs.length) return ['-map', '0:v:0', '-an'];
  const filters = inputs.map((clip, i) => {
    const chain = [
      'atrim=start=' +
        clip.sourceStartSeconds +
        ':duration=' +
        Math.min(clip.durationSeconds, clip.sourceDurationSeconds),
      'asetpts=PTS-STARTPTS',
      'aresample=48000',
      // amix 默认沿用第一路布局；先归一为双声道，避免单声道旁白把立体声音乐折叠。
      'aformat=channel_layouts=stereo',
      ...clip.gains.map(
        (g) => `volume=${g.gainDb}dB:enable='gte(t,${g.startSeconds})*lt(t,${g.endSeconds})'`,
      ),
      // aeval 按采样计算线性振幅，两路编码器在相同的时间点到达相同的增益。
      ...(clip.duckWindows ?? []).map((window) => {
        const start = window.startSeconds - clip.startSeconds;
        const end = window.endSeconds - clip.startSeconds;
        const attack = Math.min(NARRATION_DUCKING.attackSeconds, end - start);
        const depth = 1 - 10 ** (NARRATION_DUCKING.gainDb / 20);
        return `aeval='val(ch)*(1-${depth}*clip((t-(${start}))/${attack},0,1)*(1-clip((t-(${end}))/${NARRATION_DUCKING.releaseSeconds},0,1)))':c=same`;
      }),
      'adelay=' + Math.round(clip.startSeconds * 48_000) + 'S:all=1',
    ];
    return `[${i + 1}:a:0]${chain.join(',')}[a${i}]`;
  });
  const labels = inputs.map((_, i) => '[a' + i + ']').join('');
  filters.push(labels + 'amix=inputs=' + inputs.length + ':normalize=0[mix]');
  return [
    ...inputs.flatMap(({ path }) => ['-i', path]),
    '-filter_complex',
    filters.join(';'),
    '-map',
    '0:v:0',
    '-map',
    '[mix]',
    '-c:a',
    'aac',
  ];
}

async function videoEncoder(ffmpeg: Ffmpeg, preset: ExportPreset, signal: AbortSignal) {
  if (process.platform === 'darwin') {
    // 实际试编码一帧可同时发现未编入 VideoToolbox 和当前硬件无法创建编码会话的情况。
    const hardware = ['-c:v', 'h264_videotoolbox', '-q:v', '65'];
    try {
      await run(
        ffmpeg.command,
        [
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          `color=s=${preset.widthPx}x${preset.heightPx}:r=${preset.fps.numerator}/${preset.fps.denominator}`,
          '-frames:v',
          '1',
          ...hardware,
          '-f',
          'null',
          '-',
        ],
        { env: ffmpeg.env, signal, timeout: 10_000, killSignal: 'SIGKILL' },
      );
      return hardware;
    } catch {
      signal.throwIfAborted();
    }
  }
  return ['-c:v', 'mpeg4', '-q:v', '3'];
}

async function writeFrames(
  scenes: Scenes,
  rasterizer: FrameRasterizer,
  signal: AbortSignal,
  write: (frame: number, png: Buffer, changed: boolean) => Promise<void>,
  progress: (fraction: number) => void,
) {
  let previousHtml: string | undefined, png: Buffer | undefined;
  for (let index = 0; index < scenes.totalFrames; index++) {
    signal.throwIfAborted();
    const { html } = scenes.at(index, 'export');
    // Chromium 静止时可能没有新 paint；重复送入同一位图，不能据重绘次数推算时长。
    const changed = html !== previousHtml;
    if (changed || !png) png = await rasterizer.capture(html);
    signal.throwIfAborted();
    await write(index, png, changed);
    previousHtml = html;
    progress((index + 1) / scenes.totalFrames);
  }
}

type ExportContext = {
  scenes: Scenes;
  preset: ExportPreset;
  audio: AudioInput[];
  temp: string;
  signal: AbortSignal;
  progress: (fraction: number) => void;
  rasterizer?: RasterizerFactory | undefined;
};

async function encodeWithFfmpeg(ffmpeg: Ffmpeg, ctx: ExportContext) {
  const { preset, signal } = ctx;
  const video = await videoEncoder(ffmpeg, preset, signal);
  signal.throwIfAborted();
  const child = spawn(
    ffmpeg.command,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'image2pipe',
      '-vcodec',
      'png',
      '-r',
      preset.fps.numerator + '/' + preset.fps.denominator,
      '-i',
      '-',
      ...audioArgs(ctx.audio),
      ...video,
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      ctx.temp,
    ],
    { env: ffmpeg.env, stdio: ['pipe', 'ignore', 'pipe'] },
  );
  let diagnostics = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    diagnostics = (diagnostics + chunk).slice(-8192);
  });
  const failure = new AbortController();
  const active = AbortSignal.any([signal, failure.signal]);
  child.on('error', (error) => failure.abort(error));
  child.stdin.on('error', (error) => failure.abort(error));
  const closed = new Promise<void>((resolve) =>
    child.once('close', (code) => {
      if (code !== 0) failure.abort(new Error('FFmpeg 编码失败：' + (diagnostics.trim() || code)));
      resolve();
    }),
  );
  // 取消、超时或光栅化失败先关闭输入并发送 SIGTERM；不响应的编码器在半秒后强制退出。
  let forceKill: NodeJS.Timeout | undefined;
  const stop = () => {
    if (child.exitCode !== null || child.signalCode !== null || forceKill) return;
    child.stdin.destroy();
    child.kill('SIGTERM');
    forceKill = setTimeout(() => child.kill('SIGKILL'), 500);
  };
  active.addEventListener('abort', stop, { once: true });
  try {
    await withRasterizer(
      preset,
      active,
      (rasterizer) =>
        writeFrames(
          ctx.scenes,
          rasterizer,
          active,
          (_index, png) =>
            new Promise<void>((resolve, reject) => {
              child.stdin.write(png, (error) => (error ? reject(error) : resolve()));
            }),
          ctx.progress,
        ),
      ctx.rasterizer,
    );
    child.stdin.end();
    await closed;
    active.throwIfAborted();
  } catch (error) {
    stop();
    await closed;
    signal.throwIfAborted();
    if (diagnostics.trim())
      throw new Error('FFmpeg 编码失败：' + diagnostics.trim(), { cause: error });
    throw error;
  } finally {
    clearTimeout(forceKill);
    active.removeEventListener('abort', stop);
  }
}

async function encodeWithWebCodecs(ctx: ExportContext) {
  const { preset, signal } = ctx;
  try {
    await withRasterizer(
      preset,
      signal,
      async (rasterizer) => {
        const call = rasterizer.callPage;
        if (!call) throw new Error('离屏窗口没有编码接口');
        await call('encodeMp4WebCodecs', {
          widthPx: preset.widthPx,
          heightPx: preset.heightPx,
          fpsNumerator: preset.fps.numerator,
          fpsDenominator: preset.fps.denominator,
          totalFrames: ctx.scenes.totalFrames,
          hasAudio: ctx.audio.length > 0,
        });
        for (const { path, ...clip } of ctx.audio) {
          const bytes = await readFile(path, { signal });
          await call('addAudioClip', clip, bytes.toString('base64'));
        }
        await writeFrames(
          ctx.scenes,
          rasterizer,
          signal,
          (index, png, changed) =>
            call('addVideoFrame', index, ...(changed ? [png.toString('base64')] : [])),
          ctx.progress,
        );
        const size = await call('finishMp4');
        if (!Number.isSafeInteger(size) || size <= 0) throw new Error('离屏编码未产出 MP4');
        // 有界分块跨进程传输，避免大成片超过单条 IPC 消息上限。
        for (let offset = 0; offset < size; offset += 512 * 1024) {
          const length = Math.min(size - offset, 512 * 1024);
          const bytes = Buffer.from(await call('readMp4Chunk', offset, length), 'base64');
          signal.throwIfAborted();
          if (bytes.length !== length) throw new Error('MP4 数据传输不完整');
          appendFileSync(ctx.temp, bytes);
        }
      },
      ctx.rasterizer,
    );
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(
      '未找到外部 FFmpeg，WebCodecs 导出失败：' +
        (error instanceof Error ? error.message : String(error)),
      { cause: error },
    );
  }
}

let lastTimestamp = 0;
function defaultOutputPath(directory: string, workTitle: string) {
  const title = safeExportTitle(workTitle);
  // 同一毫秒内可发起多个后台任务，默认文件名也要保留各次导出的结果。
  let path: string;
  do {
    lastTimestamp = Math.max(Date.now(), lastTimestamp + 1);
    path = workPath(directory, `exports/${title}-${lastTimestamp}.mp4`);
  } while (existsSync(path));
  return path;
}

/** 按预设的有理数帧率重新解析时间轴。成功刷新同目录临时文件后 rename 是唯一发布点。 */
export async function exportWorkToMp4(
  work: WorkDocument,
  preset: ExportPreset,
  outputPath: string | undefined,
  signal: AbortSignal,
  progress: (fraction: number) => void,
  workDirectory: string,
  options: { ffmpegPath?: string; rasterizer?: RasterizerFactory } = {},
): Promise<string> {
  signal.throwIfAborted();
  const path = outputPath
    ? resolve(outputPath)
    : defaultOutputPath(workDirectory, work.metadata.title);
  if (extname(path).toLowerCase() !== '.mp4') throw new Error('成片路径必须以 .mp4 结尾');
  const ffmpeg = await findFfmpeg(options.ffmpegPath, signal);
  const scenes = await prepareOffscreenFrames(
    { ...work, fps: preset.fps },
    preset,
    signal,
    workDirectory,
    true,
  );
  const audio = audioInputs(work, scenes.prepared, workDirectory);
  signal.throwIfAborted();
  mkdirSync(dirname(path), { recursive: true });
  const temp = join(dirname(path), '.' + basename(path) + '.' + randomUUID() + '.tmp.mp4');
  closeSync(openSync(temp, 'wx', 0o600));
  try {
    const ctx = { scenes, preset, audio, temp, signal, progress, rasterizer: options.rasterizer };
    if (ffmpeg) await encodeWithFfmpeg(ffmpeg, ctx);
    else await encodeWithWebCodecs(ctx);
    signal.throwIfAborted();
    if (!statSync(temp).size) throw new Error('编码器未写入成片');
    const fd = openSync(temp, 'r+');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
    return path;
  } finally {
    // 成功后临时名已消失；取消和失败只清理本任务的文件，保留原有成片。
    rmSync(temp, { force: true });
  }
}
