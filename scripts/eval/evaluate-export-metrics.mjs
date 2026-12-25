const EPSILON = 1e-12;
const FLASH_DELTA_MIN = 18;
const FLASH_BASE_MAX = 8;
const GRID_SIZE = 4;
const QUIET_LUMA_THRESHOLD = 0.7;
const MIN_LULL_SEC = 1.2;

/** 将线性振幅转为分贝，零值返回 -120 dB。 */
function toDb(value) {
  return value <= EPSILON ? -120 : 20 * Math.log10(value);
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

/** 分析 48 kHz 立体声交错浮点 PCM 的单声道折合相位跌落与结尾 120 ms 峰值。 */
export function analyzeStereoPcmBuffer(buffer, sampleRate = 48000) {
  const frameCount = Math.floor(buffer.byteLength / 8);
  if (frameCount <= 0) {
    return { rmsDb: -120, monoFoldDropDb: 0, tailPeakDb: -120, tailAbrupt: false };
  }
  const view = new Float32Array(buffer.buffer, buffer.byteOffset, frameCount * 2);
  let stereoEnergy = 0;
  let monoEnergy = 0;
  const tailFrames = Math.min(frameCount, Math.max(1, Math.round(sampleRate * 0.12)));
  const tailStart = frameCount - tailFrames;
  let tailPeak = 0;
  for (let i = 0; i < frameCount; i++) {
    const left = view[i * 2] ?? 0;
    const right = view[i * 2 + 1] ?? 0;
    const stereo = 0.5 * (left * left + right * right);
    const mono = 0.5 * (left + right);
    stereoEnergy += stereo;
    monoEnergy += mono * mono;
    if (i >= tailStart) {
      const peak = Math.max(Math.abs(left), Math.abs(right));
      if (peak > tailPeak) tailPeak = peak;
    }
  }
  const stereoRms = Math.sqrt(stereoEnergy / frameCount);
  const monoRms = Math.sqrt(monoEnergy / frameCount);
  const rmsDb = round2(toDb(stereoRms));
  const monoFoldDropDb =
    stereoRms <= 1e-5 ? 0 : round2(Math.max(0, toDb(stereoRms) - toDb(monoRms)));
  const tailPeakDb = round2(toDb(tailPeak));
  const tailAbrupt = tailPeakDb > -18 && stereoRms > 1e-4 && tailPeakDb > rmsDb - 8;
  return { rmsDb, monoFoldDropDb, tailPeakDb, tailAbrupt };
}

function blockMeans4x4(frame, width, height) {
  const out = new Float32Array(GRID_SIZE * GRID_SIZE);
  const cellW = Math.max(1, Math.floor(width / GRID_SIZE));
  const cellH = Math.max(1, Math.floor(height / GRID_SIZE));
  for (let gy = 0; gy < GRID_SIZE; gy++) {
    const y0 = gy * cellH;
    const y1 = gy === GRID_SIZE - 1 ? height : y0 + cellH;
    for (let gx = 0; gx < GRID_SIZE; gx++) {
      const x0 = gx * cellW;
      const x1 = gx === GRID_SIZE - 1 ? width : x0 + cellW;
      out[gy * GRID_SIZE + gx] = rectMean(frame, width, [x0, y0, x1, y1]);
    }
  }
  return out;
}

function rectMean(frame, stride, box) {
  const [x0, y0, x1, y1] = box;
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y1; y++) {
    const row = y * stride;
    for (let x = x0; x < x1; x++) {
      sum += frame[row + x] ?? 0;
      count++;
    }
  }
  return count ? sum / count : 0;
}

function framePairMotion(prev, curr, width, height) {
  const cx0 = Math.floor(width * 0.2);
  const cx1 = Math.ceil(width * 0.8);
  const cy0 = Math.floor(height * 0.2);
  const cy1 = Math.ceil(height * 0.8);
  let fullSum = 0;
  let centerSum = 0;
  let centerCount = 0;
  for (let y = 0; y < height; y++) {
    const inY = y >= cy0 && y < cy1;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const diff = Math.abs((curr[row + x] ?? 0) - (prev[row + x] ?? 0));
      fullSum += diff;
      if (inY && x >= cx0 && x < cx1) {
        centerSum += diff;
        centerCount++;
      }
    }
  }
  return {
    full: fullSum / Math.max(1, width * height),
    center: centerSum / Math.max(1, centerCount),
  };
}

function detectTripleFlash(prev, curr, next, frameIndex) {
  let worstDelta = 0;
  let worstCell = -1;
  for (let i = 0; i < GRID_SIZE * GRID_SIZE; i++) {
    const dp = Math.abs((curr[i] ?? 0) - (prev[i] ?? 0));
    const dn = Math.abs((curr[i] ?? 0) - (next[i] ?? 0));
    const base = Math.abs((prev[i] ?? 0) - (next[i] ?? 0));
    const spike = Math.min(dp, dn);
    if (spike >= FLASH_DELTA_MIN && base <= FLASH_BASE_MAX && spike > worstDelta) {
      worstDelta = spike;
      worstCell = i;
    }
  }
  if (worstCell < 0) return undefined;
  return {
    frame: frameIndex,
    cell: [worstCell % GRID_SIZE, Math.floor(worstCell / GRID_SIZE)],
    lumaSpike: round2(worstDelta),
  };
}

function summarizeWindows(pairs, fps) {
  const windowSec = 0.2;
  const binCount = Math.max(1, Math.ceil(pairs.length / Math.max(1, fps * windowSec)));
  const buckets = Array.from({ length: binCount }, () => ({ full: 0, center: 0, n: 0 }));
  for (let i = 0; i < pairs.length; i++) {
    const idx = Math.min(binCount - 1, Math.floor(i / fps / windowSec));
    const bucket = buckets[idx];
    const item = pairs[i];
    if (!bucket || !item) continue;
    bucket.full += item.full;
    bucket.center += item.center;
    bucket.n++;
  }
  return buckets
    .map((b, i) => ({
      startSec: round2(i * windowSec),
      endSec: round2((i + 1) * windowSec),
      full: b.n ? round2(b.full / b.n) : 0,
      center: b.n ? round2(b.center / b.n) : 0,
    }))
    .filter((_, i) => (buckets[i]?.n ?? 0) > 0);
}

function collectLulls(windows) {
  const lulls = [];
  let start = null;
  for (const win of windows) {
    const quiet = win.full < QUIET_LUMA_THRESHOLD && win.center < QUIET_LUMA_THRESHOLD;
    if (quiet && start === null) start = win.startSec;
    if (!quiet && start !== null) {
      const durationSec = round2(win.startSec - start);
      if (durationSec >= MIN_LULL_SEC) {
        lulls.push({ startSec: start, endSec: win.startSec, durationSec });
      }
      start = null;
    }
  }
  const last = windows[windows.length - 1];
  if (start !== null && last) {
    const durationSec = round2(last.endSec - start);
    if (durationSec >= MIN_LULL_SEC) {
      lulls.push({ startSec: start, endSec: last.endSec, durationSec });
    }
  }
  return lulls;
}

/** 扫描 8-bit 灰度帧流，输出 4×4 局部 1 帧爆闪清单与 200 ms 节奏停滞分析。 */
export function analyzeGrayFrames(buffer, width, height, fps) {
  const frameBytes = width * height;
  const frameCount = Math.floor(buffer.byteLength / frameBytes);
  if (frameCount < 2) {
    return { frameCount, localFlashes: [], pacing: { avgMotion: 0, lulls: [], maxLullSec: 0 } };
  }
  const blocks = [];
  const pairs = [];
  for (let i = 0; i < frameCount; i++) {
    const curr = buffer.subarray(i * frameBytes, (i + 1) * frameBytes);
    blocks.push(blockMeans4x4(curr, width, height));
    if (i > 0) {
      const prev = buffer.subarray((i - 1) * frameBytes, i * frameBytes);
      pairs.push(framePairMotion(prev, curr, width, height));
    }
  }
  const localFlashes = [];
  for (let i = 1; i < blocks.length - 1; i++) {
    const hit = detectTripleFlash(blocks[i - 1], blocks[i], blocks[i + 1], i);
    if (hit) localFlashes.push({ ...hit, atSec: round2(i / fps) });
  }
  const windows = summarizeWindows(pairs, fps);
  const lulls = collectLulls(windows);
  const sorted = [...windows].sort((a, b) => a.full - b.full);
  const avgMotion = round2(pairs.reduce((acc, p) => acc + p.full, 0) / Math.max(1, pairs.length));
  const maxLullSec = lulls.reduce((max, item) => Math.max(max, item.durationSec), 0);
  return {
    frameCount,
    localFlashes,
    pacing: {
      avgMotion,
      lulls,
      maxLullSec,
      ...(sorted[0] ? { weakestWindow: sorted[0] } : {}),
      ...(sorted[sorted.length - 1] ? { strongestWindow: sorted[sorted.length - 1] } : {}),
    },
  };
}

/** 解析 `trace_headers` 输出中的 H.264 VUI Rec.709 标志。 */
export function parseH264VuiRec709(stderr) {
  const flag = (name) => {
    const match = stderr.match(new RegExp(`${name}\\s+[01]+\\s+=\\s+(\\d+)`));
    return match ? Number(match[1]) : undefined;
  };
  const primaries = flag('colour_primaries');
  const transfer = flag('transfer_characteristics');
  const matrix = flag('matrix_coefficients');
  const fullRange = flag('video_full_range_flag');
  const present = primaries !== undefined || transfer !== undefined || matrix !== undefined;
  return {
    present,
    ok: primaries === 1 && transfer === 1 && matrix === 1 && fullRange === 0,
    primaries,
    transfer,
    matrix,
    fullRange,
  };
}

function checkDurationAndColor(report, expect, checks) {
  if (expect.requireRec709) {
    const ok = report.video.colorTagsOk && (!report.video.vui.present || report.video.vui.ok);
    checks.push({
      id: 'rec709',
      status: ok ? 'pass' : 'fail',
      detail: ok ? 'Rec.709 tv 双层标记完整' : '缺少或错误标记 Rec.709 limited 色彩',
    });
  }
  if (expect.targetDurationSec) {
    const [minS, maxS] = expect.targetDurationSec;
    const dur = report.video.durationSec;
    const ok = dur >= minS && dur <= maxS;
    checks.push({
      id: 'duration',
      status: ok ? 'pass' : 'warn',
      detail: `时长 ${dur}s（目标 ${minS}–${maxS}s）`,
    });
  }
}

function checkAudioRules(report, expect, checks) {
  if (expect.requireAudio && !report.audio.present) {
    checks.push({ id: 'audio-present', status: 'fail', detail: '缺少音频轨' });
    return;
  }
  if (!report.audio.present) return;
  if (expect.lufsRange && report.audio.lufs !== undefined) {
    const [lo, hi] = expect.lufsRange;
    const ok = report.audio.lufs >= lo && report.audio.lufs <= hi;
    checks.push({
      id: 'lufs',
      status: ok ? 'pass' : 'warn',
      detail: `综合响度 ${report.audio.lufs} LUFS（目标 ${lo}..${hi}）`,
    });
  }
  if (expect.maxTruePeakDb !== undefined && report.audio.truePeakDb !== undefined) {
    const ok = report.audio.truePeakDb <= expect.maxTruePeakDb;
    checks.push({
      id: 'true-peak',
      status: ok ? 'pass' : 'fail',
      detail: `真峰值 ${report.audio.truePeakDb} dBTP（上限 ${expect.maxTruePeakDb}）`,
    });
  }
  if (expect.maxMonoFoldDropDb !== undefined) {
    const ok = report.audio.monoFoldDropDb < expect.maxMonoFoldDropDb;
    checks.push({
      id: 'mono-fold',
      status: ok ? 'pass' : 'fail',
      detail: `单声道折合衰减 ${report.audio.monoFoldDropDb} dB`,
    });
  }
}

/** 按基准题集期望阈值对评测报告打分，返回逐项 pass/warn/fail 列表。 */
export function evaluateAgainstBrief(report, brief) {
  const checks = [];
  const expect = { ...brief.expect, targetDurationSec: brief.targetDurationSec };
  checkDurationAndColor(report, expect, checks);
  checkAudioRules(report, expect, checks);
  if (expect.maxLocalFlashes !== undefined) {
    const count = report.visual.localFlashes.length;
    checks.push({
      id: 'local-flashes',
      status: count <= expect.maxLocalFlashes ? 'pass' : 'fail',
      detail: `检测到 ${count} 处 4×4 局部单帧爆闪`,
    });
  }
  if (expect.maxStaticLullSec !== undefined) {
    const maxLull = report.visual.pacing.maxLullSec;
    checks.push({
      id: 'pacing-lull',
      status: maxLull <= expect.maxStaticLullSec ? 'pass' : 'warn',
      detail: `最长静态停滞 ${maxLull}s（上限 ${expect.maxStaticLullSec}s）`,
    });
  }
  if (report.audio.present && report.audio.tailAbrupt) {
    checks.push({
      id: 'tail-decay',
      status: 'warn',
      detail: `结尾 120 ms 峰值 ${report.audio.tailPeakDb} dBFS，疑似硬切断`,
    });
  }
  return checks;
}
