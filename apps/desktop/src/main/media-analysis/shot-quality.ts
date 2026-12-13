import { TICKS_PER_SECOND, type Shot, type ShotQuality } from '@linetest/contracts';
import {
  ANALYSIS_INPUT_ARGS,
  createAbortError,
  detectUnsupportedCodecError,
  runFfmpegProcess,
  validateFfmpegAndSource,
} from './ffmpeg-runner.js';
import { MediaAnalysisError } from './types.js';

/** 抽样、计算或阈值变化时仅升级此版本，基础理解及转写仍可复用。 */
export const QUALITY_REVISION = 1;

// 统一到固定网格，使各分辨率的差分、位移阈值可比。最短 0.5 秒镜头有 5 个采样点。
const WIDTH = 256;
const HEIGHT = 144;
const FRAME_SIZE = WIDTH * HEIGHT;
const FPS = 10;

// 全范围灰度两端各留约 3% 的编码误差。均值距端点不到约一成、或大部分像素截断为严重。
const CLIP_MARGIN = 8;
const EXPOSURE_WARN = 48;
const EXPOSURE_BAD = 24;
const CLIPPED_WARN = 0.4;
const CLIPPED_BAD = 0.75;
// 640×360 testsrc 加高斯模糊 σ=6/8/12 后方差约 32/16/7，分别落在均方根 8/5/3 以下。
const BLUR_WARN = 64;
const BLUR_BAD = 25;
const BLUR_SEVERE = 9;
const EXTREME_EXPOSURE = 14;
// 线性插值残差约占画宽的 0.6%、1.6% 时分档，留出亚像素运动量化误差。
const SHAKE_WARN_PX = 1.5;
const SHAKE_BAD_PX = 4;
const SHAKE_SEVERE_PX = 6;
// 丢弃需要持续证据，单次闪黑或突然转向不能使整镜作废。
const PERSISTENT_RATIO = 0.9;
// 随机抖动时偶尔会有相邻两次位移近似相同，要求至少七成残差仍超过严重阈值。
const PERSISTENT_SHAKE_RATIO = 0.7;
const MIN_MOTION_SAMPLES = 3;
// 搜索范围各约占宽高的 1/8。每边额外留出细搜的偏移，取样间距与粗搜步长互质。
const SEARCH_X = 32;
const SEARCH_Y = 20;
const COARSE_STEP = 4;
const SAMPLE_STRIDE = 7;
// 无纹理区的随机噪声也能产生最小差值。相对原位至少改善两成，才采信这次位移。
const MIN_MATCH_GAIN = 0.2;

/** 取中央大块的稀疏采样点做绝对差匹配。先粗搜再逐像素细化，等分优先小位移。 */
function displacement(previous: Uint8Array, current: Uint8Array) {
  let x = 0,
    y = 0,
    best = Infinity;
  function match(dx: number, dy: number) {
    const offset = dy * WIDTH + dx;
    let error = 0;
    const marginX = SEARCH_X + COARSE_STEP;
    const marginY = SEARCH_Y + COARSE_STEP;
    for (let row = marginY; row < HEIGHT - marginY; row += SAMPLE_STRIDE) {
      for (let col = marginX; col < WIDTH - marginX; col += SAMPLE_STRIDE) {
        const i = row * WIDTH + col;
        error += Math.abs((previous[i] ?? 0) - (current[i + offset] ?? 0));
      }
      if (error > best) return;
    }
    if (error < best || (error === best && dx * dx + dy * dy < x * x + y * y)) {
      x = dx;
      y = dy;
      best = error;
    }
  }
  match(0, 0);
  if (best === 0) return { x, y };
  const original = best;
  for (let dy = -SEARCH_Y; dy <= SEARCH_Y; dy += COARSE_STEP)
    for (let dx = -SEARCH_X; dx <= SEARCH_X; dx += COARSE_STEP) match(dx, dy);
  const coarseX = x,
    coarseY = y;
  const radius = COARSE_STEP - 1;
  for (let dy = coarseY - radius; dy <= coarseY + radius; dy++)
    for (let dx = coarseX - radius; dx <= coarseX + radius; dx++) match(dx, dy);
  return best <= original * (1 - MIN_MATCH_GAIN) ? { x, y } : { x: 0, y: 0 };
}

/** 四邻域拉普拉斯方差与截断比例共用同一张灰度帧，不把图像边界当作锐利边缘。 */
function measure(frame: Uint8Array) {
  let total = 0,
    shadows = 0,
    highlights = 0,
    sum = 0,
    squares = 0;
  for (let i = 0; i < FRAME_SIZE; i++) {
    const pixel = frame[i] ?? 0;
    total += pixel;
    if (pixel <= CLIP_MARGIN) shadows++;
    if (pixel >= 255 - CLIP_MARGIN) highlights++;
    if (i < WIDTH || i >= FRAME_SIZE - WIDTH || i % WIDTH === 0 || i % WIDTH === WIDTH - 1)
      continue;
    const laplacian =
      4 * pixel -
      (frame[i - 1] ?? 0) -
      (frame[i + 1] ?? 0) -
      (frame[i - WIDTH] ?? 0) -
      (frame[i + WIDTH] ?? 0);
    sum += laplacian;
    squares += laplacian * laplacian;
  }
  const area = (WIDTH - 2) * (HEIGHT - 2);
  return {
    luma: total / FRAME_SIZE,
    shadows,
    highlights,
    variance: Math.max(0, squares / area - (sum / area) ** 2),
  };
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
  motion?: ReturnType<typeof displacement>;

  add(frame: Uint8Array, previous: Uint8Array) {
    const { luma, shadows, highlights, variance } = measure(frame);
    this.luma += luma;
    this.shadows += shadows;
    this.highlights += highlights;
    this.variance += variance;
    if (variance < BLUR_SEVERE) this.severeBlur++;
    if (Math.min(luma, 255 - luma) <= EXTREME_EXPOSURE && variance < BLUR_BAD) this.extreme++;
    if (this.count > 0) {
      const delta = displacement(previous, frame);
      if (this.motion) {
        // 相邻位移之差的一半，等于中帧偏离前后两帧连线的距离。匀速摇移抵消，切镜时重置。
        const distance = Math.hypot(delta.x - this.motion.x, delta.y - this.motion.y) / 2;
        this.residual += distance;
        if (distance >= SHAKE_BAD_PX) this.severeShake++;
      }
      this.motion = delta;
    }
    this.count++;
  }

  finish(): ShotQuality {
    const sampleCount = this.count;
    if (!sampleCount) throw new MediaAnalysisError('FFMPEG_FAILED', '镜头缺少画面质量样本');
    const meanLuma = this.luma / sampleCount;
    const shadowClipRatio = this.shadows / (sampleCount * FRAME_SIZE);
    const highlightClipRatio = this.highlights / (sampleCount * FRAME_SIZE);
    const laplacianVariance = this.variance / sampleCount;
    const residuals = sampleCount - 2;
    const shakePx = this.residual / Math.max(1, residuals);
    const issues: ShotQuality['issues'] = [];
    const dark = meanLuma <= EXPOSURE_WARN || shadowClipRatio >= CLIPPED_WARN;
    const bright = meanLuma >= 255 - EXPOSURE_WARN || highlightClipRatio >= CLIPPED_WARN;
    // 大面积截断本身会消掉纹理，避免对纯黑、纯白重复报失焦。
    const blurry = !dark && !bright && laplacianVariance < BLUR_WARN;
    if (blurry) issues.push('blurry');
    if (dark) issues.push('dark');
    if (bright) issues.push('overexposed');
    if (residuals >= MIN_MOTION_SAMPLES && shakePx >= SHAKE_WARN_PX) issues.push('shaky');
    if (
      this.extreme >= PERSISTENT_RATIO * sampleCount ||
      (blurry && this.severeBlur >= PERSISTENT_RATIO * sampleCount) ||
      (residuals >= MIN_MOTION_SAMPLES &&
        shakePx >= SHAKE_SEVERE_PX &&
        this.severeShake >= PERSISTENT_SHAKE_RATIO * residuals)
    )
      issues.push('unusable');
    const bad =
      issues.includes('unusable') ||
      (blurry && laplacianVariance < BLUR_BAD) ||
      Math.min(meanLuma, 255 - meanLuma) <= EXPOSURE_BAD ||
      Math.max(shadowClipRatio, highlightClipRatio) >= CLIPPED_BAD ||
      (residuals >= MIN_MOTION_SAMPLES && shakePx >= SHAKE_BAD_PX);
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
  let frame = Buffer.alloc(FRAME_SIZE),
    previous = Buffer.alloc(FRAME_SIZE);
  let filled = 0,
    frameIndex = 0,
    shotIndex = 0;
  const samples = shots.map(() => new ShotSamples());
  // round=up 将源帧放到不早于其 PTS 的首个采样点，防止切点后的画面混入前镜。
  const filters = [
    `fps=${FPS}:start_time=0:round=up:eof_action=pass`,
    `scale=${WIDTH}:${HEIGHT}:flags=area:out_range=full`,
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
          if (filled < FRAME_SIZE) continue;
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
