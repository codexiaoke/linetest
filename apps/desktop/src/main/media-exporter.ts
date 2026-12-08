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
import { basename, dirname, extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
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
import { findVerifiedFfmpeg, type VerifiedFfmpeg } from './ffmpeg-bin.js';
import { workPath } from './acp-policy.js';
import { AppConfigStore } from './config-store.js';
import {
  prepareOffscreenFrames,
  withRasterizer,
  type FrameRasterizer,
  type RasterizerFactory,
} from './offscreen-renderer.js';

export { verifyFfmpegLicenseBanner } from './ffmpeg-license.js';

const run = promisify(execFile);

type Ffmpeg = VerifiedFfmpeg;
type Scenes = Awaited<ReturnType<typeof prepareOffscreenFrames>>;
type AudioInput = AudioMixClip & { path: string };

/** 两种编码器共用的取段计划。仅混合 voice/audio 轨的音频素材，画面素材的内嵌声流不参与。 */
export function planAudioInputs(work: WorkDocument, prepared: PreparedWorkScenes) {
  const clips = prepared.clips.flatMap((clip) => {
    if (clip.trackKind !== 'voice' && clip.trackKind !== 'audio') return [];
    const p = clip.payload;
    if ((p.kind !== 'media' && p.kind !== 'narration') || !p.assetId) return [];
    const asset = work.assets.find((entry) => entry.id === p.assetId);
    if (!asset) throw new Error('音频素材未登记：' + p.assetId);
    if (asset.kind !== 'audio') return [];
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
    const range = p.kind === 'media' ? p.sourceRange : undefined;
    const sourceStart = range?.startTick ?? 0;
    const sourceEnd = Math.min(
      range?.endTick ?? sourceStart + endTick - startTick,
      asset.durationTicks ?? Infinity,
    );
    return [{ clip, asset, startTick, endTick, sourceStart, sourceEnd, lead: 0, tail: 0 }];
  });
  const byId = new Map(clips.map((entry) => [entry.clip.id, entry]));
  const workEnd = prepared.clips.reduce((end, c) => Math.max(end, c.timing.range.endTick), 0);
  for (const transition of work.transitions) {
    const offset = transition.audioOffsetTicks;
    if (!offset) continue;
    const from = byId.get(transition.fromClipId);
    const to = byId.get(transition.toClipId);
    if (
      !from ||
      !to ||
      from.clip.trackId !== to.clip.trackId ||
      from.endTick !== to.startTick ||
      from.sourceEnd <= from.sourceStart ||
      to.sourceEnd <= to.sourceStart
    )
      continue;
    if (offset < 0) {
      // J-cut：后镜源入点与播放起点同步提前，受源头与时间轴零点限制。
      to.lead = Math.max(to.lead, Math.min(-offset, to.startTick, to.sourceStart));
    } else {
      // L-cut：从前镜画面切点继续读原声，最多延至源尾或成片末尾。
      // 老素材未登记总时长时，只使用当前已知源区间内的余量。
      const sourceLimit = from.asset.durationTicks ?? from.sourceEnd;
      const remaining = sourceLimit - from.sourceStart - (from.endTick - from.startTick);
      from.tail = Math.max(from.tail, Math.min(offset, remaining, workEnd - from.endTick));
    }
  }
  const inputs = clips.map(
    ({ clip, asset, startTick, endTick, sourceStart, sourceEnd, lead, tail }) => {
      const audioStart = startTick - lead;
      const duration = endTick - startTick;
      const sourceOut = tail > 0 ? Math.max(sourceEnd, sourceStart + duration + tail) : sourceEnd;
      return {
        trackKind: clip.trackKind,
        asset,
        startSeconds: audioStart / TICKS_PER_SECOND,
        durationSeconds: (duration + lead + tail) / TICKS_PER_SECOND,
        sourceStartSeconds: (sourceStart - lead) / TICKS_PER_SECOND,
        sourceDurationSeconds: Math.max(0, sourceOut - sourceStart + lead) / TICKS_PER_SECOND,
        gains: clip.effects.flatMap((effect) => {
          const start = Math.max(startTick, effect.startTick),
            end = Math.min(endTick, effect.endTick);
          return effect.effect.kind === 'gain' && start < end
            ? [
                {
                  startSeconds: (start - audioStart) / TICKS_PER_SECOND,
                  endSeconds: (end - audioStart) / TICKS_PER_SECOND,
                  gainDb: effect.effect.gainDb,
                },
              ]
            : [];
        }),
      };
    },
  );
  const windows = narrationDuckWindows(
    inputs
      .filter((i) => i.trackKind === 'voice' && i.sourceDurationSeconds > 0)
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

function audioInputs(
  work: WorkDocument,
  prepared: PreparedWorkScenes,
  directory: string,
): AudioInput[] {
  return planAudioInputs(work, prepared).flatMap(({ asset, ...input }) => {
    const path =
      asset.location.kind === 'archived'
        ? workPath(directory, asset.location.path)
        : asset.location.path;
    if (!statSync(path, { throwIfNoEntry: false })?.isFile())
      throw new Error('音频文件不可用：' + path);
    return input.sourceDurationSeconds > 0 ? [{ ...input, path }] : [];
  });
}

function normalizationTarget(preset: ExportPreset) {
  return preset.normalizeLoudness === true ? (preset.targetLufs ?? -16) : undefined;
}

function audioArgs(inputs: AudioInput[], targetLufs: number | undefined) {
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
  const loudness =
    targetLufs === undefined ? '' : `,loudnorm=I=${targetLufs}:TP=-1.5:LRA=11,aresample=48000`;
  filters.push(`${labels}amix=inputs=${inputs.length}:normalize=0${loudness}[mix]`);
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
  preferFastCanvasEncode = false,
) {
  let previousHtml: string | undefined, png: Buffer | undefined;
  for (let index = 0; index < scenes.totalFrames; index++) {
    signal.throwIfAborted();
    const frame = await scenes.evaluateAt(index, 'export', rasterizer.callPage);
    if (preferFastCanvasEncode && (await frame.encodeSurface())) {
      // 通用位图复用只覆盖连续的通用静帧；从直通切回时重新提交 PNG。
      previousHtml = undefined;
      png = undefined;
    } else {
      const html = await frame.renderHtml();
      // Chromium 静止时可能没有新 paint；重复送入同一位图，不能据重绘次数推算时长。
      const changed = html !== previousHtml;
      if (changed || !png) png = await rasterizer.capture(html);
      signal.throwIfAborted();
      await write(index, png, changed);
      previousHtml = html;
    }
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
      ...audioArgs(ctx.audio, normalizationTarget(preset)),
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
        const targetLufs = normalizationTarget(preset);
        await call('encodeMp4WebCodecs', {
          widthPx: preset.widthPx,
          heightPx: preset.heightPx,
          fpsNumerator: preset.fps.numerator,
          fpsDenominator: preset.fps.denominator,
          totalFrames: ctx.scenes.totalFrames,
          hasAudio: ctx.audio.length > 0,
          ...(targetLufs === undefined ? {} : { targetLufs }),
        });
        await writeFrames(
          ctx.scenes,
          rasterizer,
          signal,
          (index, png, changed) =>
            call(
              'addVideoFrame',
              index,
              ...(changed ? [new Uint8Array(png.buffer, png.byteOffset, png.byteLength)] : []),
            ),
          ctx.progress,
          preset.preferFastCanvasEncode !== false,
        );
        // 音频在全部视频帧送完后再装入 OfflineAudioContext，降低长视频导出期间的峰值内存占用。
        for (const { path, ...clip } of ctx.audio) {
          const bytes = await readFile(path, { signal });
          await call('addAudioClip', clip, bytes.toString('base64'));
        }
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
  options: { ffmpegPath?: string | null; rasterizer?: RasterizerFactory } = {},
): Promise<string> {
  signal.throwIfAborted();
  const path = outputPath
    ? resolve(outputPath)
    : defaultOutputPath(workDirectory, work.metadata.title);
  if (extname(path).toLowerCase() !== '.mp4') throw new Error('成片路径必须以 .mp4 结尾');
  // 宿主显式传 null 表示已清空偏好，不再次读取磁盘；旧调用方仍可省略配置。
  const preferredFfmpeg =
    options.ffmpegPath === undefined ? new AppConfigStore().read().ffmpegPath : options.ffmpegPath;
  const ffmpeg = await findVerifiedFfmpeg(preferredFfmpeg ?? undefined, signal);
  const scenes = await prepareOffscreenFrames(
    { ...work, fps: preset.fps },
    preset,
    signal,
    workDirectory,
    true,
    ffmpeg,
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
