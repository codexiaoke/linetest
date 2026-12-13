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
export const QUALITY_REVISION = 2;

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
const MIN_SUPPORT = 5;
const MIN_BLOCK_VARIANCE = 25;
// 三行三列去中心。粗搜留足细搜余量，稀疏取样间距与粗搜步长互质。
const SEARCH_X = 32;
const SEARCH_Y = 20;
const COARSE_STEP = 4;
const BLOCKS: number[][] = [];
for (const top of [24, 56, 88]) {
  for (const left of [36, 98, 160]) {
    if (top === 56 && left === 98) continue;
    const points: number[] = [];
    for (let y = top; y < top + 32; y += 5)
      for (let x = left; x < left + 60; x += 5) points.push(y * WIDTH + x);
    BLOCKS.push(points);
  }
}
type Motion = { x: number; y: number };

/** 每块独立去均值并归一化对比度。沿直线移动时单块有多个等价解，合并各块对同一位移的支持再选峰。 */
function displacement(previous: Uint8Array, current: Uint8Array) {
  const blocks = BLOCKS.flatMap((points) => {
    const n = points.length;
    let sum = 0,
      squares = 0;
    for (const i of points) {
      const a = previous[i] ?? 0;
      sum += a;
      squares += a * a;
    }
    const energy = squares - (sum * sum) / n;
    return energy >= MIN_BLOCK_VARIANCE * n ? [{ points, mean: sum / n, energy }] : [];
  });
  if (blocks.length < MIN_SUPPORT) return;
  let x = 0,
    y = 0,
    best = 0,
    votes = 0;
  function match(dx: number, dy: number) {
    const offset = dy * WIDTH + dx;
    let score = 0,
      support = 0;
    for (const { points, mean, energy } of blocks) {
      let total = 0,
        power = 0,
        cross = 0;
      for (const i of points) {
        const b = current[i + offset] ?? 0;
        total += b;
        power += b * b;
        cross += (previous[i] ?? 0) * b;
      }
      const other = power - (total * total) / points.length;
      if (other < MIN_BLOCK_VARIANCE * points.length) continue;
      const correlation = (cross - mean * total) / Math.sqrt(energy * other);
      // 低相关块不拉偏搜索峰，最终位移还需八块中至少五块有强相关。
      score += Math.max(0, correlation - 0.4);
      if (correlation >= 0.7) support++;
    }
    if (score > best || (score === best && dx * dx + dy * dy < x * x + y * y)) {
      x = dx;
      y = dy;
      best = score;
      votes = support;
    }
  }
  match(0, 0);
  const initial = best;
  // 满分每块 0.6。近乎静止时略过搜索，微弱改善不足以认定位移。
  if (best >= 0.59 * blocks.length) return { x, y };
  for (let dy = -SEARCH_Y; dy <= SEARCH_Y; dy += COARSE_STEP)
    for (let dx = -SEARCH_X; dx <= SEARCH_X; dx += COARSE_STEP) match(dx, dy);
  const coarseX = x,
    coarseY = y;
  const radius = COARSE_STEP - 1;
  for (let dy = coarseY - radius; dy <= coarseY + radius; dy++)
    for (let dx = coarseX - radius; dx <= coarseX + radius; dx++) match(dx, dy);
  if (votes < MIN_SUPPORT) return;
  if (best - initial < 0.02 * blocks.length) return { x: 0, y: 0 };
  return { x, y };
}

/** 四邻域拉普拉斯方差与截断比例共用同一张灰度帧，不把图像边界当作锐利边缘。 */
function measure(frame: Uint8Array) {
  let sharpEdges = 0,
    edges = 0,
    low = 255,
    high = 0,
    maxStep = 0;
  let total = 0,
    shadows = 0,
    highlights = 0,
    sum = 0,
    squares = 0;
  for (let i = 0; i < FRAME_SIZE; i++) {
    const pixel = frame[i] ?? 0;
    total += pixel;
    low = Math.min(low, pixel);
    high = Math.max(high, pixel);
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
    maxStep = Math.max(
      maxStep,
      Math.abs(pixel - (frame[i - 1] ?? 0)),
      Math.abs(pixel - (frame[i - WIDTH] ?? 0)),
    );
    if (Math.abs(laplacian) >= 64) sharpEdges++;
    if (pixel < 255 - CLIP_MARGIN && Math.abs(laplacian) >= 48) edges++;
    sum += laplacian;
    squares += laplacian * laplacian;
  }
  const area = (WIDTH - 2) * (HEIGHT - 2);
  return {
    luma: total / FRAME_SIZE,
    // σ6 的最强边缘响应约为 46，黄昏机翼约为 95。要求多处响应，避免单个噪点掩盖失焦。
    hasDetail: edges >= 40,
    clear:
      sharpEdges >= 4 ||
      (high - low >= 16 && maxStep <= 5 && shadows + highlights < FRAME_SIZE * 0.01),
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
  motion: Motion | undefined;
  previousLuma = 0;
  flashes = 0;
  residuals = 0;
  detailedFrames = 0;
  clearFrames = 0;
  travel = 0;
  netX = 0;
  netY = 0;

  add(frame: Uint8Array, previous: Uint8Array) {
    const { luma, shadows, highlights, variance, hasDetail, clear } = measure(frame);
    if (hasDetail) this.detailedFrames++;
    if (clear) this.clearFrames++;
    this.luma += luma;
    this.shadows += shadows;
    this.highlights += highlights;
    this.variance += variance;
    if (!clear && variance < BLUR_SEVERE) this.severeBlur++;
    if (
      (luma <= EXTREME_EXPOSURE || (255 - luma <= EXTREME_EXPOSURE && !hasDetail)) &&
      variance < BLUR_BAD
    )
      this.extreme++;
    if (this.count > 0) {
      const flash = Math.abs(luma - this.previousLuma) > FLASH_LUMA_DELTA;
      if (flash) this.flashes++;
      const delta = flash ? undefined : displacement(previous, frame);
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
    this.previousLuma = luma;
    this.count++;
  }

  finish(): ShotQuality {
    const sampleCount = this.count;
    if (!sampleCount) throw new MediaAnalysisError('FFMPEG_FAILED', '镜头缺少画面质量样本');
    const meanLuma = this.luma / sampleCount;
    const shadowClipRatio = this.shadows / (sampleCount * FRAME_SIZE);
    const highlightClipRatio = this.highlights / (sampleCount * FRAME_SIZE);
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
    const issues: ShotQuality['issues'] = [];
    const dark = meanLuma <= EXPOSURE_WARN || shadowClipRatio >= CLIPPED_WARN;
    // 白底图文片尾持续保有清晰轮廓。偶尔保有细节时仍提醒过曝，避免直接判废。
    const detailed = this.detailedFrames >= sampleCount / 2;
    const whiteBackdrop =
      this.detailedFrames >= PERSISTENT_RATIO * sampleCount && highlightClipRatio >= 0.9;
    const bright =
      (meanLuma >= 255 - EXPOSURE_WARN || highlightClipRatio >= CLIPPED_WARN) && !whiteBackdrop;
    // 大面积截断本身会消掉纹理，避免对纯黑、纯白重复报失焦。
    const blurry =
      !dark &&
      !bright &&
      !whiteBackdrop &&
      laplacianVariance < BLUR_WARN &&
      this.clearFrames < sampleCount / 2;
    if (blurry) issues.push('blurry');
    if (dark) issues.push('dark');
    if (bright) issues.push('overexposed');
    if (shaky) issues.push('shaky');
    if (
      this.extreme >= PERSISTENT_RATIO * sampleCount ||
      (blurry && this.severeBlur >= PERSISTENT_RATIO * sampleCount) ||
      (reliable &&
        shakePx >= SHAKE_SEVERE_PX &&
        this.severeShake >= PERSISTENT_SHAKE_RATIO * residuals)
    )
      issues.push('unusable');
    const bad =
      issues.includes('unusable') ||
      (blurry && laplacianVariance < BLUR_BAD) ||
      meanLuma <= EXPOSURE_BAD ||
      shadowClipRatio >= CLIPPED_BAD ||
      (!detailed && (meanLuma >= 255 - EXPOSURE_BAD || highlightClipRatio >= CLIPPED_BAD)) ||
      (reliable && shakePx >= SHAKE_BAD_PX);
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
