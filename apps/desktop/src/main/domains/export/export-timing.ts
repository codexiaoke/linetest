/**
 * 导出管线阶段计时采集器（默认关闭，通过选项或环境变量 `LINETEST_EXPORT_TIMING=1` 开启）。
 * 仅运行于主进程编排与离屏宿主层，绝不进入 `scene-runtime` 纯帧求值路径。
 */

/** 导出链路各阶段累计耗时与帧统计摘要（耗时单位均为毫秒）。 */
export interface ExportTimingReport {
  /** 本次导出最终采用的编码管线标识。 */
  readonly pipeline: string;
  /** 新管线失败回退至旧管线时的原因说明；未回退时省略。 */
  readonly fallbackReason?: string;
  /** 导出区间总帧数。 */
  readonly totalFrames: number;
  /** 实际触发光栅化/编码渲染的帧数。 */
  readonly renderedFrames: number;
  /** 因连续画面未变化而复用的静止帧数。 */
  readonly reusedFrames: number;
  /** 全流程挂钟总耗时（ms）。 */
  readonly totalMs: number;
  /** 准备阶段耗时：定位 FFmpeg、加载素材与准备场景、解析音频、测量整片响度与探测视频编码器（ms）。 */
  readonly prepareMs: number;
  /** 帧求值耗时：`scenes.evaluateAt`（含视频源帧解码与首轮合成）（ms）。 */
  readonly evalFrameMs: number;
  /** 自定义 Canvas 2D / Three.js 表面渲染耗时（ms）。 */
  readonly surfaceRenderMs: number;
  /** 合成最终帧 HTML 耗时（ms）。 */
  readonly composeHtmlMs: number;
  /** 离屏页 DOM 写入与等待渲染就绪耗时：`renderSceneHtml`（ms）。 */
  readonly renderSceneHtmlMs: number;
  /** 离屏窗口截图耗时：`webContents.capturePage`（ms）。 */
  readonly capturePageMs: number;
  /** 像素编码/提取耗时：`toPNG` / `toBitmap` 或画布直出提取（ms）。 */
  readonly imageEncodeMs: number;
  /** 写 FFmpeg 管道（含背压等待）或投递 WebCodecs 帧耗时（ms）。 */
  readonly pipeWriteMs: number;
  /** 编码收尾耗时：FFmpeg 混音/限幅/+faststart 或 WebCodecs 音频混音与封装（ms）。 */
  readonly finalizeMs: number;
}

/** 内部可累计的计时字段键名。 */
export type ExportTimingStage =
  | 'prepareMs'
  | 'evalFrameMs'
  | 'surfaceRenderMs'
  | 'composeHtmlMs'
  | 'renderSceneHtmlMs'
  | 'capturePageMs'
  | 'imageEncodeMs'
  | 'pipeWriteMs'
  | 'finalizeMs';

/** 判断是否应默认开启导出阶段计时。 */
export function isExportTimingEnvEnabled(): boolean {
  const value = process.env['LINETEST_EXPORT_TIMING']?.trim().toLowerCase();
  return value === '1' || value === 'true';
}

/**
 * 轻量阶段计时器：只在开启时记录高精度单调时钟耗时，关闭时不创建实例以保持零开销。
 */
export class ExportTimingRecorder {
  private readonly startedAtMs = performance.now();
  private pipeline = 'unknown';
  private fallbackReason: string | undefined;
  private totalFrames = 0;
  private renderedFrames = 0;
  private reusedFrames = 0;
  private readonly stages: Record<ExportTimingStage, number> = {
    prepareMs: 0,
    evalFrameMs: 0,
    surfaceRenderMs: 0,
    composeHtmlMs: 0,
    renderSceneHtmlMs: 0,
    capturePageMs: 0,
    imageEncodeMs: 0,
    pipeWriteMs: 0,
    finalizeMs: 0,
  };

  /** 记录当前执行的导出管线标识。 */
  setPipeline(pipeline: string): void {
    this.pipeline = pipeline;
  }

  /** 记录从优化路径回退旧路径时的原因，并清零帧计数以便统计最终成功路径的帧分布。 */
  setFallbackReason(reason: string): void {
    this.fallbackReason = reason;
    this.renderedFrames = 0;
    this.reusedFrames = 0;
  }

  /** 设置本次导出的总帧数。 */
  setTotalFrames(count: number): void {
    this.totalFrames = count;
  }

  /** 递增实际渲染帧计数。 */
  recordRenderedFrame(): void {
    this.renderedFrames += 1;
  }

  /** 递增静止复用帧计数。 */
  recordReusedFrame(): void {
    this.reusedFrames += 1;
  }

  /** 直接累加指定阶段的耗时（ms）。 */
  add(stage: ExportTimingStage, durationMs: number): void {
    if (Number.isFinite(durationMs) && durationMs > 0) {
      this.stages[stage] += durationMs;
    }
  }

  /** 测量同步或异步任务耗时并累加到目标阶段。 */
  async measure<T>(stage: ExportTimingStage, task: () => Promise<T> | T): Promise<T> {
    const start = performance.now();
    try {
      return await task();
    } finally {
      this.stages[stage] += performance.now() - start;
    }
  }

  /** 生成只读阶段计时报告。 */
  snapshot(): ExportTimingReport {
    return {
      pipeline: this.pipeline,
      ...(this.fallbackReason ? { fallbackReason: this.fallbackReason } : {}),
      totalFrames: this.totalFrames,
      renderedFrames: this.renderedFrames,
      reusedFrames: this.reusedFrames,
      totalMs: performance.now() - this.startedAtMs,
      ...this.stages,
    };
  }
}
