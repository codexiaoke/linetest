import { appendFileSync } from 'node:fs';
import { withRasterizer } from '../rasterizer/electron-rasterizer.js';
import type { CallPage } from '../rasterizer/types.js';
import { uploadAudioClips } from './audio-mix-args.js';
import { writeFrames } from './frame-writer.js';
import { normalizationTarget, withHeartbeat, type ExportContext } from './types.js';

async function finalizeWebCodecsMp4(ctx: ExportContext, call: CallPage): Promise<void> {
  // 音频在全部视频帧送完后再装入 OfflineAudioContext，降低长视频导出期间的峰值内存占用。
  await uploadAudioClips(ctx.audio, call, ctx.signal);
  const size = await call('finishMp4');
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error('离屏编码未产出 MP4');
  // 有界分块跨进程传输，避免大成片超过单条 IPC 消息上限。
  for (let offset = 0; offset < size; offset += 512 * 1024) {
    ctx.heartbeat?.();
    const length = Math.min(size - offset, 512 * 1024);
    const bytes = Buffer.from(await call('readMp4Chunk', offset, length), 'base64');
    ctx.signal.throwIfAborted();
    if (bytes.length !== length) throw new Error('MP4 数据传输不完整');
    appendFileSync(ctx.temp, bytes);
  }
}

/** 无外部 FFmpeg 时经 Chromium WebCodecs 离屏编码并封装 MP4。 */
export async function encodeWithWebCodecs(ctx: ExportContext): Promise<void> {
  const { preset, signal, timing } = ctx;
  timing?.setPipeline('webcodecs');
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
          ...(preset.compact && { compact: true }),
          totalFrames: Math.max(1, ctx.endFrame - ctx.startFrame),
          hasAudio: ctx.audio.length > 0,
          duckGainDb: ctx.duckGainDb,
          ...(targetLufs === undefined ? {} : { targetLufs }),
        });
        await writeFrames({
          scenes: ctx.scenes,
          motionBlur: ctx.motionBlur,
          rasterizer,
          signal,
          write: (index, png, changed) =>
            call(
              'addVideoFrame',
              index,
              ...(changed ? [new Uint8Array(png.buffer, png.byteOffset, png.byteLength)] : []),
            ),
          progress: ctx.progress,
          useRawCapture: true,
          preferFastCanvasEncode: preset.preferFastCanvasEncode !== false,
          startFrame: ctx.startFrame,
          endFrame: ctx.endFrame,
          timing,
        });
        // 音频加载、OfflineAudioContext 离线混音、响度归一化与 MP4 封装不推进帧进度，定期心跳保活。
        await withHeartbeat(ctx.heartbeat, signal, () =>
          timing
            ? timing.measure('finalizeMs', () => finalizeWebCodecsMp4(ctx, call))
            : finalizeWebCodecsMp4(ctx, call),
        );
      },
      { factory: ctx.rasterizer, timing },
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
