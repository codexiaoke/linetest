export type { Shot, SilenceRange, AudioAnalysisResult } from '@linetest/contracts';
import { TICKS_PER_SECOND } from '@linetest/contracts';

/** 模型、采样、阈值或空白区算法变动时递增，独立于切镜、质量和转写。 */
export const COMPOSITION_REVISION = 1;

/** 缩至宽 320 时用 12 过滤烟花样片中 10～12 分的闪光，并保留新闻样片中 13 分的切点。 */
export const DEFAULT_SHOT_DETECTION_THRESHOLD = 12;

/** 默认最短镜头时长（0.5 秒 = 30,000 ticks），短于该值的镜头将并入相邻镜头。 */
export const DEFAULT_MIN_SHOT_DURATION_TICKS = Math.round(0.5 * TICKS_PER_SECOND);

/** 默认代表关键帧输出宽度（像素），高度按原片显示宽高比等比偶对齐。 */
export const DEFAULT_KEYFRAME_WIDTH_PX = 320;

/** 默认关键帧提取并发数，在多镜头素材上兼顾解码吞吐与系统负载。 */
export const DEFAULT_KEYFRAME_CONCURRENCY = 4;

/** 默认静音判定阈值（dBFS），与 `asr-align.ts` 中 `detectSilenceRanges` 保持一致。 */
export const DEFAULT_SILENCE_THRESHOLD_DB = -38;

/** 默认最短静音时长（秒），与 `asr-align.ts` 中 `detectSilenceRanges` 保持一致。 */
export const DEFAULT_MIN_SILENCE_SECONDS = 0.8;

/**
 * 媒体分析失败的结构化错误码：
 * - `INVALID_INPUT`：调用方入参不合法（非绝对路径、文件不存在、阈值或时长越界等）；
 * - `NOT_VIDEO`：目标文件为静态图片或无视频轨的纯音频，不能执行视频镜头切分；
 * - `UNSUPPORTED_CODEC`：当前 FFmpeg 无法解码源文件的音视频编码（例如无 AV1 解码器）；
 * - `FFMPEG_FAILED`：FFmpeg 启动异常、进程异常退出或输出无法解析。
 */
export type MediaAnalysisErrorCode =
  'INVALID_INPUT' | 'NOT_VIDEO' | 'UNSUPPORTED_CODEC' | 'FFMPEG_FAILED';

/** 媒体分析底层计算抛出的结构化错误，始终包含面向调用方的明确中文原因。 */
export class MediaAnalysisError extends Error {
  readonly code: MediaAnalysisErrorCode;
  /** 可识别到具体编码器名称时附带（例如 `'av1'`），便于上层诊断或提示。 */
  readonly codec?: string;

  constructor(code: MediaAnalysisErrorCode, message: string, options?: { codec?: string }) {
    super(message);
    this.name = 'MediaAnalysisError';
    this.code = code;
    if (options?.codec !== undefined) {
      this.codec = options.codec;
    }
  }
}

/** `detectShots` 可选配置项。 */
export interface DetectShotsOptions {
  /** `scdet` 场景变化检测阈值（0~100，默认 12）。 */
  readonly threshold?: number;
  /** 最短镜头时长（ticks，正整数，默认 30,000 即 0.5 秒）。短于该时长的镜头将并入相邻镜头。 */
  readonly minShotDurationTicks?: number;
  /** 取消信号；触发后立即终止 FFmpeg 子进程，待进程回收后抛出取消错误。 */
  readonly signal?: AbortSignal;
}

/**
 * 单个镜头的代表关键帧产物描述。
 *
 * 领域不变量：
 * - `shotIndex` 对应输入 `Shot.index`；
 * - `tick` 落在对应镜头的 `[startTick, endTick)` 范围内，表示镜头中点处实际显示的源帧 PTS；
 * - `path` 为已落盘 JPEG 的绝对路径；
 * - `widthPx` 与 `heightPx` 为从落盘 JPEG 文件头实测的像素宽高。
 */
export interface ShotKeyframe {
  readonly shotIndex: number;
  readonly tick: number;
  readonly path: string;
  readonly widthPx: number;
  readonly heightPx: number;
}

/** `extractShotKeyframes` 配置项。 */
export interface ExtractShotKeyframesOptions {
  /** 关键帧输出目录（本机绝对路径），函数会在其内为本次请求分配独立子目录。 */
  readonly outputDir: string;
  /** 目标关键帧宽度（像素，>= 2 的正偶数，默认 320），高度按原片显示宽高比等比缩放并偶对齐。 */
  readonly widthPx?: number;
  /** 并发抽帧子进程上限（正整数，默认 4）。 */
  readonly concurrency?: number;
  /** 取消信号；触发后立即终止所有在途 FFmpeg 子进程，待全部回收后抛出取消错误。 */
  readonly signal?: AbortSignal;
}

/** `analyzeAudio` 可选配置项。 */
export interface AnalyzeAudioOptions {
  /** 稳定拍速与素材内拍点检测，默认关闭。 */
  readonly detectBeats?: boolean;
  /** 静音判定阈值（dBFS，<= 0 的有限数值，默认 -38）。 */
  readonly silenceThresholdDb?: number;
  /** 最短静音时长（秒，> 0 的有限数值，默认 0.8）。 */
  readonly minSilenceSeconds?: number;
  /** 取消信号；触发后立即终止 FFmpeg 子进程，待进程回收后抛出取消错误。 */
  readonly signal?: AbortSignal;
}
