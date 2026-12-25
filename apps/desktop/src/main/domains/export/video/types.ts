import type { ExportPreset } from '@linetest/contracts';
import type { PreviewAudioResolver } from '../../../infra/editor-ports.js';
import type { VerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';
import type { CutExport } from '../cut-export.js';
import type { AudioMixClip } from '../export-bridge.js';
import type { ExportTimingRecorder, ExportTimingReport } from '../export-timing.js';
import type { OverlayExport } from '../overlay-export.js';
import type { prepareOffscreenFrames } from '../rasterizer/frame-loader.js';
import type { RasterizerFactory } from '../rasterizer/types.js';

/** 非帧推进阶段（混音、测量响度、封装收尾等）的心跳间隔，避免无进展看门狗误杀正常长导出。 */
export const EXPORT_HEARTBEAT_INTERVAL_MS = 5_000;

/** 离屏位图是全范围 sRGB；显式转为有限范围 Rec.709 并同时写全帧级与容器标记，避免跨播放器色偏发灰。 */
export const MP4_BT709_COLOR_ARGS = [
  '-vf',
  'scale=in_range=full:out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p,setsar=1,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709',
  '-color_primaries',
  'bt709',
  '-color_trc',
  'bt709',
  '-colorspace',
  'bt709',
  '-color_range',
  'tv',
] as const;

export type ExportScenes = Awaited<ReturnType<typeof prepareOffscreenFrames>>;
export type AudioInput = { clip: AudioMixClip; path: string };

/** FFmpeg 视频标准输入管道模式：`raw-bgra` 为原始像素零 PNG 极速路径，`png` 为兼容回退路径。 */
export type FfmpegVideoPipeFormat = 'raw-bgra' | 'png';

/** `audioInputs` 可选运行上下文。 */
export interface AudioInputsOptions {
  readonly signal: AbortSignal;
  readonly ffmpeg?: VerifiedFfmpeg | undefined;
  readonly heartbeat?: (() => void) | undefined;
  readonly resolvePreviewAudio?: PreviewAudioResolver | undefined;
  readonly cut?: CutExport | undefined;
}

/** 全片只计算一次增益，原始帧与 PNG 回退共用同一结果。 */
export interface MixAdjustment {
  readonly gainDb: number;
  readonly limitPeak: boolean;
}

/** `buildFfmpegEncodeArgs` 完整命令行构造参数。 */
export interface BuildFfmpegEncodeArgsInput {
  readonly preset: ExportPreset;
  readonly pipeFormat: FfmpegVideoPipeFormat;
  /** 实际送入视频管道的连续帧数，局部导出和精华版均按输出区间计算。 */
  readonly totalFrames: number;
  readonly audio: AudioInput[];
  readonly adjustment?: MixAdjustment | undefined;
  readonly videoEncoderArgs: readonly string[];
  readonly tempPath: string;
  readonly pixelFormat?: string | undefined;
}

/** `exportWorkToMp4` 运行选项：集中收口输出路径、取消信号、进度与调试钩子。 */
export interface ExportWorkToMp4Options {
  /** 仅作用于本次视频编码，省略时启用。 */
  readonly motionBlur?: boolean | undefined;
  readonly outputPath?: string | undefined;
  readonly signal: AbortSignal;
  readonly progress?: ((fraction: number) => void) | undefined;
  readonly ffmpegPath?: string | null | undefined;
  readonly exclusive?: boolean | undefined;
  readonly overlay?: OverlayExport | undefined;
  readonly rasterizer?: RasterizerFactory | undefined;
  readonly cutId?: string | undefined;
  readonly clipWindow?:
    { startFrame: number; endFrame: number; includeAudio?: boolean } | undefined;
  readonly resolvePreviewAudio?: PreviewAudioResolver | undefined;
  readonly stagedSources?: ReadonlyMap<string, string> | undefined;
  readonly heartbeat?: (() => void) | undefined;
  /** 可选开启阶段计时；开启或设置 `LINETEST_EXPORT_TIMING=1` 后，导出完成时经 `onTiming` 回传耗时分布。 */
  readonly timingEnabled?: boolean | undefined;
  readonly onTiming?: ((report: ExportTimingReport) => void) | undefined;
}

export interface ExportContext {
  readonly motionBlur: boolean;
  readonly scenes: ExportScenes;
  readonly preset: ExportPreset;
  readonly overlay?: OverlayExport | undefined;
  readonly audio: AudioInput[];
  readonly duckGainDb: number;
  readonly temp: string;
  readonly signal: AbortSignal;
  readonly progress: (fraction: number) => void;
  readonly heartbeat?: (() => void) | undefined;
  readonly rasterizer?: RasterizerFactory | undefined;
  readonly startFrame: number;
  readonly endFrame: number;
  readonly timing?: ExportTimingRecorder | undefined;
}

/**
 * 为不推进帧进度的导出阶段提供定时心跳保活，阶段结束或中止时立即清除定时器。
 * 注意：逐帧渲染循环不包裹此辅助函数，以便真正卡帧时仍能被看门狗捕获。
 */
export async function withHeartbeat<T>(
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

export function normalizationTarget(preset: ExportPreset): number | undefined {
  return preset.normalizeLoudness === true ? (preset.targetLufs ?? -16) : undefined;
}

/** 按像素总数兼容横竖屏。高帧率给运动细节多留码率，不改变作品时间基。 */
export function hardwareVideoEncoderArgs(
  preset: ExportPreset,
  platform: NodeJS.Platform,
): string[] | undefined {
  const pixels = preset.widthPx * preset.heightPx;
  const uhd = pixels >= 3840 * 2160;
  const hd = pixels >= 1920 * 1080;
  const rate =
    (uhd ? 8 : hd ? 3 : 2) * (preset.fps.numerator > 30 * preset.fps.denominator ? 1.5 : 1);
  if (platform === 'darwin') {
    // 质量模式保留简单画面的低码率，另限复杂场景的峰值，避免固定码率反而增大静帧文件。
    const quality = preset.compact
      ? ['-q:v', '50', '-maxrate', `${rate}M`, '-bufsize', `${rate * 2}M`]
      : ['-q:v', '65'];
    return ['-c:v', 'h264_videotoolbox', ...quality];
  }
  if (platform === 'win32') {
    const target = preset.compact ? rate : uhd ? 24 : hd ? 10 : 6;
    return ['-c:v', 'h264_mf', '-b:v', `${target}M`];
  }
  return undefined;
}
