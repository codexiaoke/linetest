import { TICKS_PER_SECOND, type Shot, type ShotQuality } from '@linetest/contracts';
import {
  ANALYSIS_INPUT_ARGS,
  createAbortError,
  detectUnsupportedCodecError,
  runFfmpegProcess,
  validateFfmpegAndSource,
} from './ffmpeg-runner.js';
import {
  QUALITY_FRAME_SIZE,
  QUALITY_HEIGHT,
  QUALITY_WIDTH,
  estimateFrameDisplacement,
  measureFrameQuality,
  type FrameMotion,
} from './shot-quality-metrics.js';
import { MediaAnalysisError } from './types.js';

/** 抽样、计算或阈值变化时仅升级此版本，基础理解及转写仍可复用。 */
export const QUALITY_REVISION = 2;

const FPS = 10;
// 均值距端点不到约一成、或大部分像素截断为严重。
const EXPOSURE_WARN = 48;
const EXPOSURE_BAD = 24;
const CLIPPED_WARN = 0.4;
const CLIPPED_BAD = 0.75;
// 640×360 testsrc 加高斯模糊 σ=6/8/12 后方差约 32/16/7，分别落在均方根 8/5/3 以下。
const BLUR_WARN = 64;
const BLUR_BAD = 25;
const BLUR_SEVERE = 9;
const EXTREME_EXPOSURE = 14;
// 256 像素宽的实拍抽样中，局部手部动作约 1.70 px，轻微手持回摆约 1.84 px。
const SHAKE_WARN_PX = 1.75;
const SHAKE_BAD_PX = 4;
const SHAKE_SEVERE_PX = 6;
// 丢弃需要持续证据，单次闪黑或突然转向不能使整镜作废。
const PERSISTENT_RATIO = 0.9;
// 随机抖动时偶尔会有相邻两次位移近似相同，要求至少七成残差仍超过严重阈值。
const PERSISTENT_SHAKE_RATIO = 0.7;
const MIN_MOTION_SAMPLES = 3;
const MIN_RELIABLE_RESIDUALS = 15;
// 帧间均值跳变约一成时，大片强光会同时改变多块纹理，直接断开位移序列。
const FLASH_LUMA_DELTA = 24;

function isExtremeExposure(luma: number, hasDetail: boolean, variance: number): boolean {
  if (variance >= BLUR_BAD) return false;
  return luma <= EXTREME_EXPOSURE || (255 - luma <= EXTREME_EXPOSURE && !hasDetail);
}

interface ShotSummaryMetrics {
  readonly sampleCount: number;
  readonly meanLuma: number;
  readonly shadowClipRatio: number;
  readonly highlightClipRatio: number;
  readonly laplacianVariance: number;
  readonly residuals: number;
  readonly reliable: boolean;
  readonly shakePx: number;
  readonly shaky: boolean;
  readonly detailed: boolean;
  readonly whiteBackdrop: boolean;
  readonly severeBlur: number;
  readonly extreme: number;
  readonly severeShake: number;
  readonly clearFrames: number;
}

function isUnusableShot(m: ShotSummaryMetrics, blurry: boolean): boolean {
  if (m.extreme >= PERSISTENT_RATIO * m.sampleCount) return true;
  if (blurry && m.severeBlur >= PERSISTENT_RATIO * m.sampleCount) return true;
  return (
    m.reliable &&
    m.shakePx >= SHAKE_SEVERE_PX &&
    m.severeShake >= PERSISTENT_SHAKE_RATIO * m.residuals
  );
}

function collectShotIssues(m: ShotSummaryMetrics): {
  issues: ShotQuality['issues'];
  blurry: boolean;
} {
  const dark = m.meanLuma <= EXPOSURE_WARN || m.shadowClipRatio >= CLIPPED_WARN;
  const bright =
    (m.meanLuma >= 255 - EXPOSURE_WARN || m.highlightClipRatio >= CLIPPED_WARN) && !m.whiteBackdrop;
  // 大面积截断本身会消掉纹理，避免对纯黑、纯白重复报失焦。
  const clearEnough = m.clearFrames >= m.sampleCount / 2;
  const blurry =
    !dark && !bright && !m.whiteBackdrop && m.laplacianVariance < BLUR_WARN && !clearEnough;
  const issues: ShotQuality['issues'] = [];
  if (blurry) issues.push('blurry');
  if (dark) issues.push('dark');
  if (bright) issues.push('overexposed');
  if (m.shaky) issues.push('shaky');
  if (isUnusableShot(m, blurry)) issues.push('unusable');
  return { issues, blurry };
}

function isBadShot(
  m: ShotSummaryMetrics,
  issues: readonly ShotQuality['issues'][number][],
  blurry: boolean,
): boolean {
  if (issues.includes('unusable')) return true;
  if (blurry && m.laplacianVariance < BLUR_BAD) return true;
  if (m.meanLuma <= EXPOSURE_BAD || m.shadowClipRatio >= CLIPPED_BAD) return true;
  const badHighlight = m.meanLuma >= 255 - EXPOSURE_BAD || m.highlightClipRatio >= CLIPPED_BAD;
  if (!m.detailed && badHighlight) return true;
  return m.reliable && m.shakePx >= SHAKE_BAD_PX;
}

class ShotSamples {
  count = 0;
  luma = 0;
  shadows = 0;
  highlights = 0;
  variance = 0;
  severeBlur = 0;
  extreme = 0;
  residual = 0;
  severeShake = 0;
  motion: FrameMotion | undefined;
  previousLuma = 0;
  flashes = 0;
  residuals = 0;
  detailedFrames = 0;
  clearFrames = 0;
  travel = 0;
  netX = 0;
  netY = 0;

  private recordMotion(frame: Uint8Array, previous: Uint8Array, luma: number): void {
    const flash = Math.abs(luma - this.previousLuma) > FLASH_LUMA_DELTA;
    if (flash) this.flashes++;
    const delta = flash ? undefined : estimateFrameDisplacement(previous, frame);
    if (delta) {
      this.travel += Math.hypot(delta.x, delta.y);
      this.netX += delta.x;
      this.netY += delta.y;
    }
    if (this.motion && delta) {
      // 相邻位移的一阶差分消除匀速轨迹，缓慢加速只留下很小的残差。无效帧对切断轨迹。
      const distance = Math.hypot(delta.x - this.motion.x, delta.y - this.motion.y) / 2;
      this.residual += distance;
      this.residuals++;
      if (distance >= SHAKE_BAD_PX) this.severeShake++;
    }
    this.motion = delta;
  }

  add(frame: Uint8Array, previous: Uint8Array): void {
    const { luma, shadows, highlights, variance, hasDetail, clear } = measureFrameQuality(frame);
    if (hasDetail) this.detailedFrames++;
    if (clear) this.clearFrames++;
    this.luma += luma;
    this.shadows += shadows;
    this.highlights += highlights;
    this.variance += variance;
    if (!clear && variance < BLUR_SEVERE) this.severeBlur++;
    if (isExtremeExposure(luma, hasDetail, variance)) this.extreme++;
    if (this.count > 0) this.recordMotion(frame, previous, luma);
    this.previousLuma = luma;
    this.count++;
  }

  finish(): ShotQuality {
    const sampleCount = this.count;
    if (!sampleCount) throw new MediaAnalysisError('FFMPEG_FAILED', '镜头缺少画面质量样本');
    const meanLuma = this.luma / sampleCount;
    const shadowClipRatio = this.shadows / (sampleCount * QUALITY_FRAME_SIZE);
    const highlightClipRatio = this.highlights / (sampleCount * QUALITY_FRAME_SIZE);
    const laplacianVariance = this.variance / sampleCount;
    const residuals = this.residuals;
    const reliable = residuals >= MIN_RELIABLE_RESIDUALS && this.flashes * 2 <= sampleCount - 1;
    const shakePx = this.residual / Math.max(1, residuals);
    // 单向推摇起停时也会有残差。净位移接近总路程时，轻微速度波动不当作来回抖动。
    const oneWay = Math.hypot(this.netX, this.netY) >= this.travel * 0.95;
    const shaky =
      residuals >= MIN_MOTION_SAMPLES &&
      shakePx >= SHAKE_WARN_PX &&
      (!oneWay || shakePx >= SHAKE_BAD_PX);
    // 白底图文片尾持续保有清晰轮廓。偶尔保有细节时仍提醒过曝，避免直接判废。
    const metrics: ShotSummaryMetrics = {
      sampleCount,
      meanLuma,
      shadowClipRatio,
      highlightClipRatio,
      laplacianVariance,
      residuals,
      reliable,
      shakePx,
      shaky,
      detailed: this.detailedFrames >= sampleCount / 2,
      whiteBackdrop:
        this.detailedFrames >= PERSISTENT_RATIO * sampleCount && highlightClipRatio >= 0.9,
      severeBlur: this.severeBlur,
      extreme: this.extreme,
      severeShake: this.severeShake,
      clearFrames: this.clearFrames,
    };
    const { issues, blurry } = collectShotIssues(metrics);
    const bad = isBadShot(metrics, issues, blurry);
    return {
      grade: bad ? 'bad' : issues.length ? 'warn' : 'good',
      issues,
      sampleCount,
      laplacianVariance,
      meanLuma,
      shadowClipRatio,
      highlightClipRatio,
      shakePx,
    };
  }
}

/** 已核验原片按镜头半开区间流式统计。只保留两帧，取消或输出不完整时整批不发布。 */
export async function analyzeShotQuality(
  ffmpegPath: string,
  sourcePath: string,
  shots: readonly Shot[],
  signal: AbortSignal,
): Promise<ShotQuality[]> {
  if (signal.aborted) throw createAbortError(signal);
  validateFfmpegAndSource(ffmpegPath, sourcePath);
  if (!shots.length) return [];
  let frame = Buffer.alloc(QUALITY_FRAME_SIZE);
  let previous = Buffer.alloc(QUALITY_FRAME_SIZE);
  let filled = 0;
  let frameIndex = 0;
  let shotIndex = 0;
  const samples = shots.map(() => new ShotSamples());
  // round=up 将源帧放到不早于其 PTS 的首个采样点，防止切点后的画面混入前镜。
  const filters = [
    `fps=${FPS}:start_time=0:round=up:eof_action=pass`,
    `scale=${QUALITY_WIDTH}:${QUALITY_HEIGHT}:flags=area:out_range=full`,
    'format=gray',
  ];
  const result = await runFfmpegProcess(
    ffmpegPath,
    [
      ...ANALYSIS_INPUT_ARGS,
      '-copyts',
      '-start_at_zero',
      '-i',
      sourcePath,
      '-map',
      '0:V:0',
      '-vf',
      filters.join(','),
      '-fps_mode',
      'passthrough',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    {
      signal,
      onStdout(chunk) {
        let offset = 0;
        while (offset < chunk.length) {
          const size = chunk.copy(frame, filled, offset);
          offset += size;
          filled += size;
          if (filled < QUALITY_FRAME_SIZE) continue;
          const tick = Math.round((frameIndex++ * TICKS_PER_SECOND) / FPS);
          while (tick >= (shots[shotIndex]?.endTick ?? Infinity)) shotIndex++;
          samples[shotIndex]?.add(frame, previous);
          [previous, frame] = [frame, previous];
          filled = 0;
        }
      },
    },
  );
  if (result.exitCode !== 0 || filled) {
    throw (
      detectUnsupportedCodecError(result.stderrHead + result.stderrTail, 'video') ??
      new MediaAnalysisError('FFMPEG_FAILED', '无法完整读取画面质量样本')
    );
  }
  return samples.map((s) => s.finish());
}
