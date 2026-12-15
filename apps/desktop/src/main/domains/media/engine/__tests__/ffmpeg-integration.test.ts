import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TICKS_PER_SECOND } from '@linetest/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MediaAnalysisError, analyzeAudio, detectShots, extractShotKeyframes } from '../index.js';

/**
 * 解析测试使用的 LGPL FFmpeg 路径：
 * 1. 优先读取 `LINETEST_FFMPEG_PATH`（支持 worktree 中指向主仓库只读 vendor 目录）；
 * 2. 其次读取当前仓库随包目录 `apps/desktop/vendor/ffmpeg/<platform>-<arch>/ffmpeg(.exe)`；
 * 3. 若均不存在则返回 `undefined`，以下真实 FFmpeg 集成测试按约定跳过。
 */
function resolveTestFfmpegPath(): string | undefined {
  const fromEnv = process.env.LINETEST_FFMPEG_PATH?.trim();
  if (fromEnv && statSync(fromEnv, { throwIfNoEntry: false })?.isFile()) {
    return fromEnv;
  }
  const binaryName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const vendorCandidate = fileURLToPath(
    new URL(
      `../../../../../../vendor/ffmpeg/${process.platform}-${process.arch}/${binaryName}`,
      import.meta.url,
    ),
  );
  if (statSync(vendorCandidate, { throwIfNoEntry: false })?.isFile()) {
    return vendorCandidate;
  }
  return undefined;
}

const ffmpegPath = resolveTestFfmpegPath();

function runSynth(args: readonly string[]): void {
  if (!ffmpegPath) throw new Error('缺少测试用 FFmpeg');
  execFileSync(ffmpegPath, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', ...args], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
}

describe.skipIf(!ffmpegPath)('media-analysis 真实 FFmpeg 合成素材集成测试', () => {
  let rootDir = '';
  let threeShotsPath = '';
  let shortMiddleShotPath = '';
  let singleShotPath = '';
  let ntsc2997Path = '';
  let vfrPath = '';
  let portraitPath = '';
  let toneSilenceTonePath = '';
  let silentAudioPath = '';
  let stillImagePath = '';
  let longVideoPath = '';

  beforeAll(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'lt-media-analysis-int-'));

    // 1. 三段拼接视频（红 2s + smptebars 2s + testsrc 2s，25fps，无音轨，切点在 2.0s 与 4.0s）
    threeShotsPath = join(rootDir, 'three-shots.mp4');
    runSynth([
      '-f',
      'lavfi',
      '-i',
      'color=c=red:s=640x360:r=25:d=2',
      '-f',
      'lavfi',
      '-i',
      'smptebars=s=640x360:r=25:d=2',
      '-f',
      'lavfi',
      '-i',
      'testsrc=s=640x360:r=25:d=2',
      '-filter_complex',
      '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
      '-map',
      '[v]',
      '-c:v',
      'mpeg4',
      '-q:v',
      '3',
      threeShotsPath,
    ]);

    // 2. 含短于 0.5s 中间镜头的三段拼接（红 2s + 蓝 0.24s + testsrc 2s，25fps）
    shortMiddleShotPath = join(rootDir, 'short-middle.mp4');
    runSynth([
      '-f',
      'lavfi',
      '-i',
      'color=c=red:s=320x240:r=25:d=2',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=320x240:r=25:d=0.24',
      '-f',
      'lavfi',
      '-i',
      'testsrc=s=320x240:r=25:d=2',
      '-filter_complex',
      '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
      '-map',
      '[v]',
      '-c:v',
      'mpeg4',
      '-q:v',
      '3',
      shortMiddleShotPath,
    ]);

    // 3. 无切点单镜头视频（3s 25fps，无音轨）
    singleShotPath = join(rootDir, 'single-shot.mp4');
    runSynth([
      '-f',
      'lavfi',
      '-i',
      'color=c=navy:s=320x240:r=25:d=3',
      '-c:v',
      'mpeg4',
      '-q:v',
      '3',
      singleShotPath,
    ]);

    // 4. 29.97 fps（30000/1001）两段拼接视频（60 帧红 + 60 帧 smptebars）
    ntsc2997Path = join(rootDir, 'ntsc-2997.mp4');
    runSynth([
      '-f',
      'lavfi',
      '-i',
      'color=c=red:s=320x240:r=30000/1001:d=2.002',
      '-f',
      'lavfi',
      '-i',
      'smptebars=s=320x240:r=30000/1001:d=2.002',
      '-filter_complex',
      '[0:v][1:v]concat=n=2:v=1:a=0[v]',
      '-map',
      '[v]',
      '-c:v',
      'mpeg4',
      '-q:v',
      '3',
      ntsc2997Path,
    ]);

    // 5. 真可变帧率 VFR 视频（前 2s 为 15fps 红色，后 2s 为 30fps smptebars，切点 2.0s = 120,000 ticks）
    vfrPath = join(rootDir, 'vfr.mp4');
    runSynth([
      '-f',
      'lavfi',
      '-i',
      'color=c=red:s=320x240:r=15:d=2',
      '-f',
      'lavfi',
      '-i',
      'smptebars=s=320x240:r=30:d=2',
      '-filter_complex',
      '[0:v]settb=1/60000,setpts=PTS-STARTPTS[v0];[1:v]settb=1/60000,setpts=PTS-STARTPTS[v1];[v0][v1]concat=n=2:v=1:a=0,settb=1/60000[v]',
      '-map',
      '[v]',
      '-fps_mode',
      'passthrough',
      '-enc_time_base',
      '1/60000',
      '-video_track_timescale',
      '60000',
      '-c:v',
      'mpeg4',
      '-q:v',
      '3',
      vfrPath,
    ]);

    // 6. 竖屏视频（1080x1920，2s，25fps）
    portraitPath = join(rootDir, 'portrait.mp4');
    runSynth([
      '-f',
      'lavfi',
      '-i',
      'smptebars=s=1080x1920:r=25:d=2',
      '-c:v',
      'mpeg4',
      '-q:v',
      '5',
      portraitPath,
    ]);

    // 7. 正弦音（2s）+ 静音（1.5s）+ 正弦音（2s）音频（48kHz stereo WAV）
    toneSilenceTonePath = join(rootDir, 'tone-silence-tone.wav');
    runSynth([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=2',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=48000:cl=mono:d=1.5',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=660:sample_rate=48000:duration=2',
      '-filter_complex',
      '[0:a]volume=0.25[a0];[2:a]volume=0.25[a2];[a0][1:a][a2]concat=n=3:v=0:a=1[a]',
      '-map',
      '[a]',
      '-ac',
      '2',
      '-ar',
      '48000',
      toneSilenceTonePath,
    ]);

    // 8. 纯静音音频（2s）
    silentAudioPath = join(rootDir, 'silent.wav');
    runSynth(['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=2', silentAudioPath]);

    // 9. 纯静态图片（PNG）
    stillImagePath = join(rootDir, 'still.png');
    runSynth([
      '-f',
      'lavfi',
      '-i',
      'color=c=orange:s=320x240:d=0.1',
      '-frames:v',
      '1',
      stillImagePath,
    ]);

    // 10. 较长合成视频用于测试真实 FFmpeg 中途取消（30s 720p）
    longVideoPath = join(rootDir, 'long-cancel.mp4');
    runSynth([
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=1280x720:r=30:d=30',
      '-c:v',
      'mpeg4',
      '-q:v',
      '8',
      longVideoPath,
    ]);
  });

  afterAll(() => {
    if (rootDir) rmSync(rootDir, { recursive: true, force: true });
  });

  it('三段拼接视频切点误差不超过 1 帧且首尾覆盖全长', async () => {
    if (!ffmpegPath) return;
    const shots = await detectShots(ffmpegPath, threeShotsPath);
    const oneFrameTicks = Math.round(TICKS_PER_SECOND / 25); // 2400 ticks

    expect(shots).toHaveLength(3);
    expect(shots[0]?.index).toBe(0);
    expect(shots[0]?.startTick).toBe(0);
    expect(shots[0]?.score).toBe(0);
    expect(Math.abs((shots[1]?.startTick ?? 0) - 2 * TICKS_PER_SECOND)).toBeLessThanOrEqual(
      oneFrameTicks,
    );
    expect(Math.abs((shots[2]?.startTick ?? 0) - 4 * TICKS_PER_SECOND)).toBeLessThanOrEqual(
      oneFrameTicks,
    );
    expect(shots[0]?.endTick).toBe(shots[1]?.startTick);
    expect(shots[1]?.endTick).toBe(shots[2]?.startTick);
    expect(Math.abs((shots[2]?.endTick ?? 0) - 6 * TICKS_PER_SECOND)).toBeLessThanOrEqual(
      oneFrameTicks,
    );
    expect((shots[1]?.score ?? 0) > 12).toBe(true);
    expect((shots[2]?.score ?? 0) > 12).toBe(true);
  });

  it('短于 0.5 秒的中间镜头按规则并入相邻镜头，无切点返回全长单镜头', async () => {
    if (!ffmpegPath) return;
    const merged = await detectShots(ffmpegPath, shortMiddleShotPath);
    expect(merged).toHaveLength(2);
    expect(merged[0]?.startTick).toBe(0);
    expect(merged[0]?.endTick).toBe(merged[1]?.startTick);
    for (const shot of merged) {
      expect(shot.endTick - shot.startTick).toBeGreaterThanOrEqual(30_000);
    }

    const single = await detectShots(ffmpegPath, singleShotPath);
    expect(single).toHaveLength(1);
    expect(single[0]?.startTick).toBe(0);
    expect(single[0]?.endTick).toBe(3 * TICKS_PER_SECOND);
    expect(single[0]?.score).toBe(0);
  });

  it('29.97 fps 与可变帧率（VFR）视频切点误差均不超过 1 帧', async () => {
    if (!ffmpegPath) return;
    const ntscShots = await detectShots(ffmpegPath, ntsc2997Path);
    const ntscFrameTicks = Math.ceil((TICKS_PER_SECOND * 1001) / 30_000); // 2002 ticks
    expect(ntscShots).toHaveLength(2);
    expect(ntscShots[0]?.startTick).toBe(0);
    expect(ntscShots[0]?.endTick).toBe(ntscShots[1]?.startTick);
    // 60 帧 @ 30000/1001 fps = 2.002s = 120,120 ticks
    expect(Math.abs((ntscShots[1]?.startTick ?? 0) - 120_120)).toBeLessThanOrEqual(ntscFrameTicks);

    const vfrShots = await detectShots(ffmpegPath, vfrPath);
    const vfrMaxFrameTicks = Math.round(TICKS_PER_SECOND / 15); // 4000 ticks（15fps 帧间隔）
    expect(vfrShots).toHaveLength(2);
    expect(vfrShots[0]?.startTick).toBe(0);
    expect(vfrShots[0]?.endTick).toBe(vfrShots[1]?.startTick);
    expect(Math.abs((vfrShots[1]?.startTick ?? 0) - 2 * TICKS_PER_SECOND)).toBeLessThanOrEqual(
      vfrMaxFrameTicks,
    );
    expect(Math.abs((vfrShots[1]?.endTick ?? 0) - 4 * TICKS_PER_SECOND)).toBeLessThanOrEqual(
      vfrMaxFrameTicks,
    );
  });

  it('纯图片与纯音频调用 detectShots 明确抛出 NOT_VIDEO 错误', async () => {
    if (!ffmpegPath) return;
    await expect(detectShots(ffmpegPath, stillImagePath)).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof MediaAnalysisError &&
        err.code === 'NOT_VIDEO' &&
        err.message.includes('静态图片'),
    );
    await expect(detectShots(ffmpegPath, toneSilenceTonePath)).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof MediaAnalysisError &&
        err.code === 'NOT_VIDEO' &&
        err.message.includes('视频轨'),
    );
  });

  it('extractShotKeyframes 正确输出横屏与竖屏宽 320 等比 JPEG 且无残留临时文件', async () => {
    if (!ffmpegPath) return;
    const landscapeOut = join(rootDir, 'kf-landscape');
    const shots = await detectShots(ffmpegPath, threeShotsPath);
    const keyframes = await extractShotKeyframes(ffmpegPath, threeShotsPath, shots, {
      outputDir: landscapeOut,
    });

    expect(keyframes).toHaveLength(3);
    for (let i = 0; i < shots.length; i += 1) {
      const shot = shots[i];
      const kf = keyframes[i];
      expect(kf).toBeDefined();
      expect(shot).toBeDefined();
      if (!kf || !shot) continue;
      expect(kf.shotIndex).toBe(shot.index);
      expect(kf.tick).toBe(Math.floor((shot.startTick + shot.endTick) / 2));
      expect(basename(kf.path)).toBe(`shot-${String(shot.index).padStart(4, '0')}.jpg`);
      expect(existsSync(kf.path)).toBe(true);
      expect(kf.widthPx).toBe(320);
      expect(kf.heightPx).toBe(180);
    }
    expect(readdirSync(landscapeOut).filter((name) => name.includes('.tmp.'))).toHaveLength(0);

    // 竖屏 1080x1920 等比缩放到宽 320 -> 320x568
    const portraitOut = join(rootDir, 'kf-portrait');
    const portraitShots = await detectShots(ffmpegPath, portraitPath);
    const portraitKeyframes = await extractShotKeyframes(ffmpegPath, portraitPath, portraitShots, {
      outputDir: portraitOut,
    });
    expect(portraitKeyframes).toHaveLength(1);
    expect(portraitKeyframes[0]?.widthPx).toBe(320);
    expect(portraitKeyframes[0]?.heightPx).toBe(568);
  });

  it('长 VFR 帧覆盖中点时取该帧的像素和实际 PTS，并校正非方形像素', async () => {
    if (!ffmpegPath) return;
    const file = join(rootDir, 'held-frame.mp4');
    // 深绿帧在 0 秒，亮绿帧从 0.1 秒保持到 2 秒，随后是白帧。
    runSynth([
      '-f',
      'lavfi',
      '-i',
      'color=c=0x00dd00:s=160x160:r=10:d=3',
      '-vf',
      "drawbox=c=lime:t=fill:enable='eq(n,1)',drawbox=c=white:t=fill:enable='gte(n,20)',select='eq(n,0)+eq(n,1)+gte(n,20)',setsar=2",
      '-fps_mode',
      'passthrough',
      '-c:v',
      'mpeg4',
      file,
    ]);
    const shots = await detectShots(ffmpegPath, file);
    expect(shots.map((shot) => [shot.startTick, shot.endTick])).toEqual([
      [0, 120_000],
      [120_000, 180_000],
    ]);
    const [held] = await extractShotKeyframes(ffmpegPath, file, shots, {
      outputDir: join(rootDir, 'held'),
    });
    expect(held).toMatchObject({ tick: 6_000, widthPx: 320, heightPx: 160 });
    if (!held) throw new Error('缺少长帧图像');
    const rgb = execFileSync(ffmpegPath, [
      '-v',
      'error',
      '-i',
      held.path,
      '-vf',
      'scale=1:1',
      '-frames:v',
      '1',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      'pipe:1',
    ]);
    expect(rgb[0]).toBeLessThan(10);
    expect(rgb[1]).toBeGreaterThan(240);
    expect(rgb[2]).toBeLessThan(10);
  });

  it('批次部分完成后解码失败会回滚本次图片，并保留上次成功的输出', async () => {
    if (!ffmpegPath) return;
    const destination = join(rootDir, 'retry');
    const shots = await detectShots(ffmpegPath, singleShotPath);
    const initial = await extractShotKeyframes(ffmpegPath, singleShotPath, shots, {
      outputDir: destination,
    });
    const previous = readdirSync(destination);
    await expect(
      extractShotKeyframes(
        ffmpegPath,
        singleShotPath,
        [...shots, { index: 1, startTick: 300_000, endTick: 360_000, score: 20 }],
        { outputDir: destination, concurrency: 1 },
      ),
    ).rejects.toMatchObject({ code: 'FFMPEG_FAILED' });
    expect(readdirSync(destination)).toEqual(previous);
    for (const frame of initial) expect(statSync(frame.path).size).toBeGreaterThan(0);
  });

  it('音轨早于视频开始且结束更晚时，切点、帧和静音各自落在素材时间轴上', async () => {
    if (!ffmpegPath) return;
    const file = join(rootDir, 'offset.mkv');
    runSynth([
      '-itsoffset',
      '1',
      '-f',
      'lavfi',
      '-i',
      "color=c=black:s=160x90:r=10:d=2,drawbox=c=white:t=fill:enable='gte(t,1)'",
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=48000:cl=mono:d=5',
      '-map',
      '0:v',
      '-map',
      '1:a',
      '-fps_mode',
      'passthrough',
      '-c:v',
      'mpeg4',
      '-c:a',
      'pcm_s16le',
      file,
    ]);
    const shots = await detectShots(ffmpegPath, file);
    expect(shots.map((s) => [s.startTick, s.endTick])).toEqual([
      [0, 120_000],
      [120_000, 180_000],
    ]);
    const frames = await extractShotKeyframes(ffmpegPath, file, shots, {
      outputDir: join(rootDir, 'offset'),
    });
    expect(frames.map((f) => f.tick)).toEqual([60_000, 150_000]);
    expect(await analyzeAudio(ffmpegPath, file)).toMatchObject({
      hasAudio: true,
      silences: [{ startTick: 0, endTick: 300_000 }],
    });
  });

  it('1 kHz 标准正弦音的响度与真峰值符合幅值', async () => {
    if (!ffmpegPath) return;
    const file = join(rootDir, 'reference-tone.wav');
    runSynth(['-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000:duration=8', file]);
    const result = await analyzeAudio(ffmpegPath, file);
    expect(result.hasAudio).toBe(true);
    if (!result.hasAudio) return;
    // lavfi sine 的单声道峰值幅度为 1/8，均方电平比峰值低约 3 dB。
    expect(result.truePeakDbtp).toBeCloseTo(-18.06, 0);
    expect(result.integratedLoudnessLufs).toBeCloseTo(-21.1, 0);
    expect(result.loudnessRangeLu).toBe(0);
  });

  it('有效视频中间出现坏包时拒绝整次分析', async () => {
    if (!ffmpegPath) return;
    const file = join(rootDir, 'damaged.avi');
    runSynth(['-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=25:d=1', '-c:v', 'mpeg4', file]);
    const data = readFileSync(file);
    // AVI 中破坏第二个 MPEG-4 帧头，容器、首帧和后续帧仍可读取。
    const marker = Buffer.from([0, 0, 1, 0xb6]);
    const first = data.indexOf(marker);
    const second = data.indexOf(marker, first + marker.length);
    expect(first).toBeGreaterThan(0);
    expect(second).toBeGreaterThan(first);
    data.fill(0xfe, second, second + 32);
    writeFileSync(file, data);
    await expect(detectShots(ffmpegPath, file)).rejects.toMatchObject({ code: 'FFMPEG_FAILED' });
  });

  it.each([
    ['24000/1001', 50_050],
    ['60', 20_000],
  ] as const)('%s fps 的 20 帧视频按最后一个帧尾一次换算到 ticks', async (rate, expectedEnd) => {
    if (!ffmpegPath) return;
    const file = join(rootDir, `fps-${expectedEnd}.mp4`);
    runSynth([
      '-f',
      'lavfi',
      '-i',
      `color=s=160x90:r=${rate}`,
      '-frames:v',
      '20',
      '-c:v',
      'mpeg4',
      file,
    ]);
    expect(await detectShots(ffmpegPath, file)).toEqual([
      { index: 0, score: 0, startTick: 0, endTick: expectedEnd },
    ]);
  });

  it('可调阈值与最短静音时长作用于真实滤镜', async () => {
    if (!ffmpegPath) return;
    expect(await detectShots(ffmpegPath, threeShotsPath, { threshold: 100 })).toHaveLength(1);
    const audio = await analyzeAudio(ffmpegPath, toneSilenceTonePath, { minSilenceSeconds: 2 });
    expect(audio).toMatchObject({ hasAudio: true, silences: [] });
    const quiet = await analyzeAudio(ffmpegPath, toneSilenceTonePath, { silenceThresholdDb: -1 });
    expect(quiet).toMatchObject({ hasAudio: true, silences: [{ startTick: 0, endTick: 330_000 }] });
  });

  it('analyzeAudio 精确检出静音区间（误差 <= 50ms）、计算响度并正确处理无音轨视频与纯静音', async () => {
    if (!ffmpegPath) return;
    const audioResult = await analyzeAudio(ffmpegPath, toneSilenceTonePath);
    expect(audioResult.hasAudio).toBe(true);
    if (!audioResult.hasAudio) return;

    const toleranceTicks = Math.round(0.05 * TICKS_PER_SECOND); // 50ms = 3000 ticks
    expect(audioResult.silences).toHaveLength(1);
    expect(
      Math.abs((audioResult.silences[0]?.startTick ?? 0) - 2 * TICKS_PER_SECOND),
    ).toBeLessThanOrEqual(toleranceTicks);
    expect(
      Math.abs((audioResult.silences[0]?.endTick ?? 0) - 3.5 * TICKS_PER_SECOND),
    ).toBeLessThanOrEqual(toleranceTicks);
    expect(Number.isFinite(audioResult.integratedLoudnessLufs)).toBe(true);
    expect(audioResult.integratedLoudnessLufs).toBeLessThan(0);
    expect(audioResult.integratedLoudnessLufs).toBeGreaterThan(-40);
    expect(Number.isFinite(audioResult.loudnessRangeLu)).toBe(true);
    expect(Number.isFinite(audioResult.truePeakDbtp)).toBe(true);
    expect(audioResult.truePeakDbtp).toBeLessThan(0);

    // 无音轨视频返回 { hasAudio: false }
    const noAudioResult = await analyzeAudio(ffmpegPath, singleShotPath);
    expect(noAudioResult).toEqual({ hasAudio: false });

    // 纯静音音频不报错且峰值正确表达为 -Infinity
    const silentResult = await analyzeAudio(ffmpegPath, silentAudioPath);
    expect(silentResult.hasAudio).toBe(true);
    if (!silentResult.hasAudio) return;
    expect(silentResult.silences).toHaveLength(1);
    expect(silentResult.truePeakDbtp).toBe(-Infinity);
  });

  it('真实 FFmpeg 执行中途 abort 时立即终止子进程并抛出取消错误', async () => {
    if (!ffmpegPath) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30);
    try {
      await expect(
        detectShots(ffmpegPath, longVideoPath, { signal: controller.signal }),
      ).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      clearTimeout(timer);
    }

    // 已取消的 signal 调用三个函数均立即抛取消错误且不产出脏文件
    const aborted = new AbortController();
    aborted.abort();
    await expect(
      extractShotKeyframes(
        ffmpegPath,
        threeShotsPath,
        [{ index: 0, startTick: 0, endTick: 60_000, score: 0 }],
        { outputDir: join(rootDir, 'kf-aborted'), signal: aborted.signal },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    await expect(
      analyzeAudio(ffmpegPath, toneSilenceTonePath, { signal: aborted.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});
