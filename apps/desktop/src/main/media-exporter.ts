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
  effectiveDuckGainDb,
  NARRATION_DUCKING,
  TICKS_PER_SECOND,
  type ExportPreset,
  type WorkDocument,
} from '@linetest/contracts';
import type { PreparedWorkScenes } from '@linetest/scene-runtime';
import type { AudioMixClip } from '../offscreen/protocol.js';
import {
  AUDIO_MIX_SAMPLE_RATE,
  audioIntervals,
  audioSourceSamples,
  audioTimelineSamples,
  gainAmplitude,
  resolveAudioMix,
} from '../renderer/features/preview/audio-schedule.js';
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
import { wavFileDuration } from './wav.js';

export { verifyFfmpegLicenseBanner } from './ffmpeg-license.js';

const run = promisify(execFile);

/** 非帧推进阶段（混音、loudnorm、封装收尾等）的心跳间隔，避免无进展看门狗误杀正常长导出。 */
const EXPORT_HEARTBEAT_INTERVAL_MS = 5_000;

/**
 * 为不推进帧进度的导出阶段提供定时心跳保活，阶段结束或中止时立即清除定时器。
 * 注意：逐帧渲染循环不包裹此辅助函数，以便真正卡帧时仍能被看门狗捕获。
 */
async function withHeartbeat<T>(
  heartbeat: (() => void) | undefined,
  signal: AbortSignal,
  stage: () => Promise<T>,
  intervalMs = EXPORT_HEARTBEAT_INTERVAL_MS,
): Promise<T> {
  if (!heartbeat) return stage();
  heartbeat();
  const timer = setInterval(() => {
    if (!signal.aborted) heartbeat();
  }, intervalMs);
  timer.unref?.();
  try {
    return await stage();
  } finally {
    clearInterval(timer);
  }
}

type Ffmpeg = VerifiedFfmpeg;
type Scenes = Awaited<ReturnType<typeof prepareOffscreenFrames>>;
type AudioInput = { clip: AudioMixClip; path: string };

/** 两种编码器都沿用预览的取段、轨道及增益计划，文件路径只由宿主解析。 */
export function planAudioInputs(work: WorkDocument, prepared: PreparedWorkScenes) {
  return audioIntervals(prepared, work.assets, work.tracks, work.audioMix).map(
    ({ timing, asset }) => ({ ...timing, asset }),
  );
}

async function decodedVoiceDuration(path: string, ffmpeg: Ffmpeg, signal: AbortSignal) {
  if (extname(path).toLowerCase() === '.wav') {
    // 短于 RIFF 头、格式块和数据块最小长度的文件交由正式导出报告解码错误。
    if (statSync(path).size < 44) return;
    try {
      return wavFileDuration(path) / TICKS_PER_SECOND;
    } catch {
      // 压缩 WAV 也可导入，交由本次导出的解码器确定末尾。
    }
  }
  const { stdout } = await run(
    ffmpeg.command,
    [
      '-v',
      'error',
      '-nostdin',
      '-progress',
      'pipe:1',
      '-stats_period',
      '3600',
      '-i',
      path,
      '-map',
      '0:a:0',
      '-af',
      `aresample=${AUDIO_MIX_SAMPLE_RATE},asetpts=N/SR/TB`,
      '-c:a',
      'pcm_f32le',
      '-f',
      'null',
      '-',
    ],
    { env: ffmpeg.env, signal, killSignal: 'SIGKILL' },
  );
  // 无输出样本时 FFmpeg 的结束进度报告 N/A。读解码后的样本时钟，避开容器估算时长。
  const end = [...stdout.matchAll(/^out_time_us=(\d+|N\/A)$/gm)].at(-1)?.[1];
  if (end === undefined) throw new Error('无法确定人声音频的解码时长：' + path);
  return end === 'N/A' ? 0 : Number(end) / 1_000_000;
}

/** 解析宿主文件路径。FFmpeg 导出以实际人声长度重建闪避，离屏端在自己解码后完成同一步骤。 */
export async function audioInputs(
  work: WorkDocument,
  prepared: PreparedWorkScenes,
  directory: string,
  signal: AbortSignal,
  ffmpeg?: Ffmpeg,
  heartbeat?: () => void,
): Promise<AudioInput[]> {
  const entries = audioIntervals(prepared, work.assets, work.tracks, work.audioMix).map(
    ({ asset, timing }) => {
      const path =
        asset.location.kind === 'archived'
          ? workPath(directory, asset.location.path)
          : asset.location.path;
      if (!statSync(path, { throwIfNoEntry: false })?.isFile())
        throw new Error('音频文件不可用：' + path);
      return { timing, path };
    },
  );
  const gain = effectiveDuckGainDb(work.audioMix);
  if (!ffmpeg || !entries.some(({ timing }) => timing.duckWindows))
    return entries.map(({ timing, path }) => ({ clip: timing, path }));
  const durations = new Map<string, number | undefined>();
  for (const { path, timing } of entries) {
    signal.throwIfAborted();
    if (timing.voice && !durations.has(path)) {
      heartbeat?.();
      durations.set(path, await decodedVoiceDuration(path, ffmpeg, signal));
    }
  }
  const decoded = entries.map((entry) => {
    const decodedDuration = durations.get(entry.path);
    return decodedDuration === undefined ? entry : { ...entry, decodedDuration };
  });
  return resolveAudioMix(decoded, gain).map(({ timing, path }) => ({ clip: timing, path }));
}

function normalizationTarget(preset: ExportPreset) {
  return preset.normalizeLoudness === true ? (preset.targetLufs ?? -16) : undefined;
}

/** 为 FFmpeg 生成限长循环及逐采样混音滤镜。第 0 路输入保留给视频。 */
export function audioArgs(inputs: AudioInput[], targetLufs: number | undefined) {
  if (!inputs.length) return ['-map', '0:v:0', '-an'];
  // swresample 在纯单声道输入时固定使用等功率系数，显式按 Web Audio 扬声器规则上混。
  // 单声道复制左右，立体声逐通道保留，四声道和 5.1 按同一扬声器矩阵折叠。
  const stereo = [0, 1].map(
    (ch) =>
      `if(eq(nb_in_channels,4),0.5*(val(${ch})+val(${ch + 2})),val(${ch})+if(eq(nb_in_channels,6),sqrt(0.5)*(val(2)+val(${ch + 4})),0))`,
  );
  const filters = inputs.map(({ clip }, i) => {
    const source = audioSourceSamples(clip);
    const timeline = audioTimelineSamples(clip);
    const duration = timeline.end - timeline.start;
    const phase = timeline.phase;
    // aloop 会把登记上限收紧到实际 EOF。先循环再跳过累计相位，效果等同按实际周期取模。
    const take = clip.loop
      ? Math.min(source.length, phase + duration, 2_147_483_647)
      : Math.min(source.length, duration);
    const trackGainDb = clip.trackGainDb ?? 0;
    const duckGainDb = clip.duckGainDb ?? 0;
    const chain = [
      'aresample=' + AUDIO_MIX_SAMPLE_RATE,
      'atrim=start_sample=' + source.start + ':end_sample=' + (source.start + take),
      'asetpts=N/SR/TB',
      `aeval='${stereo.join('|')}':c=stereo`,
      // aeval 输出双精度，循环缓冲和后续混音只需 Web Audio 的 32 位浮点样本。
      'aformat=channel_layouts=stereo:sample_fmts=fltp',
      ...(clip.loop && take > 0
        ? [
            'aloop=loop=-1:size=' + take,
            'atrim=start_sample=' + phase + ':end_sample=' + (phase + duration),
            'asetpts=N/SR/TB',
          ]
        : []),
      ...(trackGainDb === 0 ? [] : ['volume=' + trackGainDb + 'dB']),
      ...clip.gains.map((gain) => {
        const { startSeconds: start, endSeconds: end, fadeInSeconds, fadeOutSeconds } = gain;
        const attack = fadeInSeconds ? `clip((t-${start})/${fadeInSeconds},0,1)` : '1';
        const release = fadeOutSeconds ? `clip((${end}-t)/${fadeOutSeconds},0,1)` : '1';
        // 每个效果窗内从零淡变，窗外保持单位增益；串联后重叠窗逐采样相乘。
        const active = `gte(t,${start})*lt(t,${end})`;
        return `aeval='val(ch)*if(${active},${gainAmplitude(gain.gainDb)}*min(${attack},${release}),1)':c=same`;
      }),
      ...(duckGainDb === 0 ? [] : (clip.duckWindows ?? [])).map((window) => {
        const origin = timeline.start / AUDIO_MIX_SAMPLE_RATE;
        const start = window.startSeconds - origin;
        const end = window.endSeconds - origin;
        const attack = Math.min(NARRATION_DUCKING.attackSeconds, end - start);
        const depth = 1 - gainAmplitude(duckGainDb);
        return `aeval='val(ch)*(1-${depth}*clip((t-(${start}))/${attack},0,1)*(1-clip((t-(${end}))/${NARRATION_DUCKING.releaseSeconds},0,1)))':c=same`;
      }),
      'adelay=' + timeline.start + 'S:all=1',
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

/** 按预设区间裁剪并平移混音计划，使局部临时预览片保留精确人声与闪避对齐。 */
export function sliceAudioInputsForWindow(
  inputs: readonly AudioInput[],
  windowStartSec: number,
  windowEndSec: number,
): AudioInput[] {
  const windowDur = Math.max(0, windowEndSec - windowStartSec);
  if (windowDur <= 0) return [];
  const sliced: AudioInput[] = [];
  for (const { clip, path } of inputs) {
    const clipStart = clip.startSeconds;
    const clipEnd = clipStart + clip.durationSeconds;
    const ovStart = Math.max(clipStart, windowStartSec);
    const ovEnd = Math.min(clipEnd, windowEndSec);
    if (ovEnd <= ovStart + 1e-4) continue;
    const trimHead = ovStart - clipStart;
    const durationSeconds = ovEnd - ovStart;
    const gains = clip.gains
      .map((g) => {
        const gStart = Math.max(0, g.startSeconds - trimHead);
        const gEnd = Math.min(durationSeconds, g.endSeconds - trimHead);
        return gEnd > gStart ? { ...g, startSeconds: gStart, endSeconds: gEnd } : undefined;
      })
      .filter((g): g is NonNullable<typeof g> => g !== undefined);
    const duckWindows = clip.duckWindows
      ?.map((w) => {
        const dStart = Math.max(0, w.startSeconds - windowStartSec);
        const dEnd = Math.min(windowDur, w.endSeconds - windowStartSec);
        return dEnd > dStart ? { startSeconds: dStart, endSeconds: dEnd } : undefined;
      })
      .filter((w): w is NonNullable<typeof w> => w !== undefined);
    const nextClip: AudioMixClip = {
      ...clip,
      startSeconds: ovStart - windowStartSec,
      durationSeconds,
      ...(clip.loop
        ? { loopOffsetSeconds: (clip.loopOffsetSeconds ?? 0) + trimHead }
        : {
            sourceStartSeconds: clip.sourceStartSeconds + trimHead,
            sourceDurationSeconds: Math.max(0, clip.sourceDurationSeconds - trimHead),
          }),
      gains,
      ...(duckWindows ? { duckWindows } : {}),
    };
    sliced.push({ clip: nextClip, path });
  }
  return sliced;
}

async function writeFrames(
  scenes: Scenes,
  rasterizer: FrameRasterizer,
  signal: AbortSignal,
  write: (frame: number, png: Buffer, changed: boolean) => Promise<void>,
  progress: (fraction: number) => void,
  preferFastCanvasEncode = false,
  startFrame = 0,
  endFrame = scenes.totalFrames,
) {
  const safeStart = Math.max(0, startFrame);
  const safeEnd = Math.max(safeStart + 1, endFrame);
  const total = safeEnd - safeStart;
  let previousHtml: string | undefined, png: Buffer | undefined;
  for (let offset = 0; offset < total; offset++) {
    const index = safeStart + offset;
    signal.throwIfAborted();
    const frame = await scenes.evaluateAt(index, 'export', rasterizer.callPage);
    if (preferFastCanvasEncode && safeStart === 0 && (await frame.encodeSurface())) {
      // 通用位图复用只覆盖连续的通用静帧；从直通切回时重新提交 PNG。
      previousHtml = undefined;
      png = undefined;
    } else {
      const html = await frame.renderHtml();
      // Chromium 静止时可能没有新 paint；重复送入同一位图，不能据重绘次数推算时长。
      const changed = html !== previousHtml;
      if (changed || !png) png = await rasterizer.capture(html);
      signal.throwIfAborted();
      await write(offset, png, changed);
      previousHtml = html;
    }
    progress((offset + 1) / total);
  }
}

type ExportContext = {
  scenes: Scenes;
  preset: ExportPreset;
  audio: AudioInput[];
  duckGainDb: number;
  temp: string;
  signal: AbortSignal;
  progress: (fraction: number) => void;
  heartbeat?: (() => void) | undefined;
  rasterizer?: RasterizerFactory | undefined;
  startFrame: number;
  endFrame: number;
};

async function encodeWithFfmpeg(ffmpeg: Ffmpeg, ctx: ExportContext) {
  const { preset, signal } = ctx;
  const video = await withHeartbeat(ctx.heartbeat, signal, () =>
    videoEncoder(ffmpeg, preset, signal),
  );
  signal.throwIfAborted();
  const child = spawn(
    ffmpeg.command,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-progress',
      'pipe:1',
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
    { env: ffmpeg.env, stdio: ['pipe', 'pipe', 'pipe'] },
  );
  // 消费 FFmpeg 进度输出并顺带触发心跳，避免 stdout 缓冲区写满阻塞子进程。
  child.stdout.on('data', () => {
    ctx.heartbeat?.();
  });
  let diagnostics = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    diagnostics = (diagnostics + chunk).slice(-8192);
    ctx.heartbeat?.();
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
          false,
          ctx.startFrame,
          ctx.endFrame,
        ),
      ctx.rasterizer,
    );
    child.stdin.end();
    // 收尾阶段包含编码器排空、混音、loudnorm 响度归一化与 +faststart 重排，帧进度已停止增长，持续心跳保活。
    await withHeartbeat(ctx.heartbeat, active, () => closed);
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
        ctx.heartbeat?.();
        await call('encodeMp4WebCodecs', {
          widthPx: preset.widthPx,
          heightPx: preset.heightPx,
          fpsNumerator: preset.fps.numerator,
          fpsDenominator: preset.fps.denominator,
          totalFrames: Math.max(1, ctx.endFrame - ctx.startFrame),
          hasAudio: ctx.audio.length > 0,
          duckGainDb: ctx.duckGainDb,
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
          ctx.startFrame,
          ctx.endFrame,
        );
        // 音频加载、OfflineAudioContext 离线混音、响度归一化、MP4 封装收尾与分块读取不推进帧进度，定期心跳保活。
        await withHeartbeat(ctx.heartbeat, signal, async () => {
          // 音频在全部视频帧送完后再装入 OfflineAudioContext，降低长视频导出期间的峰值内存占用。
          for (const { path, clip } of ctx.audio) {
            ctx.heartbeat?.();
            const bytes = await readFile(path, { signal });
            await call('addAudioClip', clip, bytes.toString('base64'));
          }
          const size = await call('finishMp4');
          if (!Number.isSafeInteger(size) || size <= 0) throw new Error('离屏编码未产出 MP4');
          // 有界分块跨进程传输，避免大成片超过单条 IPC 消息上限。
          for (let offset = 0; offset < size; offset += 512 * 1024) {
            ctx.heartbeat?.();
            const length = Math.min(size - offset, 512 * 1024);
            const bytes = Buffer.from(await call('readMp4Chunk', offset, length), 'base64');
            signal.throwIfAborted();
            if (bytes.length !== length) throw new Error('MP4 数据传输不完整');
            appendFileSync(ctx.temp, bytes);
          }
        });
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
  options: {
    ffmpegPath?: string | null;
    rasterizer?: RasterizerFactory;
    clipWindow?: { startFrame: number; endFrame: number; includeAudio?: boolean };
    stagedSources?: ReadonlyMap<string, string>;
    heartbeat?: () => void;
  } = {},
): Promise<string> {
  signal.throwIfAborted();
  const heartbeat = options.heartbeat;
  const path = outputPath
    ? resolve(outputPath)
    : defaultOutputPath(workDirectory, work.metadata.title);
  if (extname(path).toLowerCase() !== '.mp4') throw new Error('成片路径必须以 .mp4 结尾');
  // 宿主显式传 null 表示已清空偏好，不再次读取磁盘；旧调用方仍可省略配置。
  const preferredFfmpeg =
    options.ffmpegPath === undefined ? new AppConfigStore().read().ffmpegPath : options.ffmpegPath;
  const ffmpeg = await withHeartbeat(heartbeat, signal, () =>
    findVerifiedFfmpeg(preferredFfmpeg ?? undefined, signal),
  );
  const scenes = await withHeartbeat(heartbeat, signal, () =>
    prepareOffscreenFrames(
      { ...work, fps: preset.fps },
      preset,
      signal,
      workDirectory,
      true,
      ffmpeg,
      options.stagedSources,
    ),
  );
  const startFrame = Math.max(0, options.clipWindow?.startFrame ?? 0);
  const endFrame = Math.max(startFrame + 1, options.clipWindow?.endFrame ?? scenes.totalFrames);
  const rawAudio =
    options.clipWindow?.includeAudio === false
      ? []
      : await withHeartbeat(heartbeat, signal, () =>
          audioInputs(work, scenes.prepared, workDirectory, signal, ffmpeg, heartbeat),
        );
  const rate = preset.fps.denominator > 0 ? preset.fps.numerator / preset.fps.denominator : 30;
  const audio = options.clipWindow
    ? sliceAudioInputsForWindow(rawAudio, startFrame / rate, endFrame / rate)
    : rawAudio;
  signal.throwIfAborted();
  mkdirSync(dirname(path), { recursive: true });
  const temp = join(dirname(path), '.' + basename(path) + '.' + randomUUID() + '.tmp.mp4');
  closeSync(openSync(temp, 'wx', 0o600));
  try {
    const ctx = {
      scenes,
      preset,
      audio,
      duckGainDb: effectiveDuckGainDb(work.audioMix),
      temp,
      signal,
      progress,
      heartbeat,
      rasterizer: options.rasterizer,
      startFrame,
      endFrame,
    };
    if (ffmpeg) await encodeWithFfmpeg(ffmpeg, ctx);
    else await encodeWithWebCodecs(ctx);
    signal.throwIfAborted();
    heartbeat?.();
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
