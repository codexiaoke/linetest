import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TICKS_PER_SECOND } from '@linetest/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { createAudioStderrParser } from '../audio-analysis.js';
import { detectUnsupportedCodecError, runFfmpegProcess } from '../ffmpeg-runner.js';
import { parseJpegDimensions } from '../keyframe-extractor.js';
import { buildShotsFromCuts } from '../shot-detection.js';
import {
  DEFAULT_MIN_SHOT_DURATION_TICKS,
  MediaAnalysisError,
  analyzeAudio,
  detectShots,
  extractShotKeyframes,
} from '../index.js';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ESRCH') {
      return false;
    }
    throw error;
  }
}

describe('buildShotsFromCuts', () => {
  it('无切点时返回覆盖全长的单个镜头', () => {
    const shots = buildShotsFromCuts(10 * TICKS_PER_SECOND, []);
    expect(shots).toEqual([{ index: 0, startTick: 0, endTick: 10 * TICKS_PER_SECOND, score: 0 }]);
  });

  it('将乱序、越界与重复切点归一化为首尾相接的升序镜头', () => {
    const shots = buildShotsFromCuts(6 * TICKS_PER_SECOND, [
      { tick: 0, score: 50 },
      { tick: 6 * TICKS_PER_SECOND, score: 40 },
      { tick: 4 * TICKS_PER_SECOND, score: 25 },
      { tick: 2 * TICKS_PER_SECOND, score: 15 },
      { tick: 2 * TICKS_PER_SECOND, score: 22 },
    ]);
    expect(shots).toEqual([
      { index: 0, startTick: 0, endTick: 2 * TICKS_PER_SECOND, score: 0 },
      { index: 1, startTick: 2 * TICKS_PER_SECOND, endTick: 4 * TICKS_PER_SECOND, score: 22 },
      { index: 2, startTick: 4 * TICKS_PER_SECOND, endTick: 6 * TICKS_PER_SECOND, score: 25 },
    ]);
  });

  it('将短于 0.5 秒的首镜头并入右侧、尾镜头并入左侧', () => {
    const shots = buildShotsFromCuts(
      5 * TICKS_PER_SECOND,
      [
        { tick: 12_000, score: 18 }, // 0.2s 首镜头
        { tick: 288_000, score: 20 }, // 尾镜头 0.2s
      ],
      DEFAULT_MIN_SHOT_DURATION_TICKS,
    );
    expect(shots).toEqual([{ index: 0, startTick: 0, endTick: 5 * TICKS_PER_SECOND, score: 0 }]);
  });

  it('中间短镜头优先消除低分弱边界并保留高分强切点', () => {
    // 0..2s | (弱边界 13) | 2..2.2s | (强切点 38) | 2.2..5s -> 应并入左侧，保留 2.2s 强切点
    const mergeLeft = buildShotsFromCuts(5 * TICKS_PER_SECOND, [
      { tick: 120_000, score: 13 },
      { tick: 132_000, score: 38 },
    ]);
    expect(mergeLeft).toEqual([
      { index: 0, startTick: 0, endTick: 132_000, score: 0 },
      { index: 1, startTick: 132_000, endTick: 300_000, score: 38 },
    ]);

    // 0..2s | (强切点 42) | 2..2.2s | (弱边界 14) | 2.2..5s -> 应并入右侧，保留 2.0s 强切点
    const mergeRight = buildShotsFromCuts(5 * TICKS_PER_SECOND, [
      { tick: 120_000, score: 42 },
      { tick: 132_000, score: 14 },
    ]);
    expect(mergeRight).toEqual([
      { index: 0, startTick: 0, endTick: 120_000, score: 0 },
      { index: 1, startTick: 120_000, endTick: 300_000, score: 42 },
    ]);
  });

  it('视频总时长不足 0.5 秒时返回单个全长镜头', () => {
    const shots = buildShotsFromCuts(15_000, [{ tick: 7_500, score: 30 }]);
    expect(shots).toEqual([{ index: 0, startTick: 0, endTick: 15_000, score: 0 }]);
  });
});

describe('detectUnsupportedCodecError', () => {
  it('识别随包 FFmpeg 缺少 AV1 软解时的明确错误与编码名', () => {
    const stderr = [
      'Stream #0:0: Video: av1 (Main), yuv420p(tv), 1920x1080',
      "[av1 @ 0x1] Your platform doesn't support hardware accelerated AV1 decoding.",
      '[dec:av1 @ 0x2] Error submitting packet to decoder: Function not implemented',
    ].join('\n');
    const error = detectUnsupportedCodecError(stderr, 'video', 'av1');
    expect(error).toBeInstanceOf(MediaAnalysisError);
    expect(error?.code).toBe('UNSUPPORTED_CODEC');
    expect(error?.codec).toBe('av1');
    expect(error?.message).toContain('av1');
  });

  it('识别音频解码器缺失错误，普通错误不误判', () => {
    const audioErr = detectUnsupportedCodecError(
      'Decoder (codec ac4) not found for input',
      'audio',
    );
    expect(audioErr?.code).toBe('UNSUPPORTED_CODEC');
    expect(audioErr?.codec).toBe('ac4');
    expect(audioErr?.message).toContain('音频编码（ac4）');

    expect(detectUnsupportedCodecError('Invalid data found when processing input', 'video')).toBe(
      undefined,
    );
  });
});

describe('parseJpegDimensions 与 createAudioStderrParser', () => {
  it('能正确解析 JPEG SOF0 尺寸并拒绝非法字节流', () => {
    // 构造最小合法 JPEG（SOI + SOF0: height=568, width=320 + EOI）
    const bytes = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x02, 0x38, 0x01, 0x40, 0x01, 0x01, 0x11, 0x00,
      0xff, 0xd9,
    ]);
    expect(parseJpegDimensions(bytes)).toEqual({ widthPx: 320, heightPx: 568 });
    expect(() => parseJpegDimensions(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]))).toThrow(
      MediaAnalysisError,
    );
  });

  it('正确解析纯静音 -inf 峰值并补全文件尾部未闭合的静音区间', () => {
    const parser = createAudioStderrParser(0.8);
    const lines = [
      '  Duration: 00:00:10.00, start: 0.000000, bitrate: 705 kb/s',
      'size=N/A time=00:00:04.00',
      '  Stream #0:0: Audio: pcm_s16le, 48000 Hz, stereo, s16',
      '[Parsed_silencedetect_0 @ 0x1] silence_start: 2.5',
      '[Parsed_ebur128_1 @ 0x2] Summary:',
      '  Integrated loudness:',
      '    I:         -70.0 LUFS',
      '    Threshold: -80.0 LUFS',
      '  Loudness range:',
      '    LRA:        0.0 LU',
      '  True peak:',
      '    Peak:       -inf dBFS',
    ];
    for (const line of lines) parser.feedLine(line);
    const parsed = parser.finalize();
    expect(parsed.silences).toEqual([{ startTick: 150_000, endTick: 240_000 }]);
    expect(parsed.integratedLoudnessLufs).toBe(-70);
    expect(parsed.loudnessRangeLu).toBe(0);
    expect(parsed.truePeakDbtp).toBe(-Infinity);
  });
});

describe('入参校验与子进程取消回收', () => {
  it('拒绝相对路径或不存在的源文件', async () => {
    await expect(detectShots('ffmpeg', 'relative/video.mp4')).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    const dir = createTempDir('lt-ma-invalid-');
    await expect(analyzeAudio('ffmpeg', join(dir, 'missing.mp4'))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    const file = join(dir, 'dummy.mp4');
    writeFileSync(file, 'placeholder');
    await expect(
      extractShotKeyframes('ffmpeg', file, [], { outputDir: 'relative/out' }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it.each([0, 7])('子进程退出码为 %i 时，返回前已经回收记录的 PID', async (code) => {
    const result = await runFfmpegProcess(process.execPath, [
      '-e',
      `console.error(process.pid);process.exitCode=${code}`,
    ]);
    expect(result.exitCode).toBe(code);
    const pid = Number(result.stderrTail.trim());
    expect(pid).toBeGreaterThan(0);
    expect(isProcessAlive(pid)).toBe(false);
  });

  it('取消时立即终止子进程并等待退出回收后再抛出 AbortError', async () => {
    const dir = createTempDir('lt-ma-abort-');
    const pidFile = join(dir, 'child.pid');
    const script = `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`;
    const controller = new AbortController();

    const running = runFfmpegProcess(process.execPath, ['-e', script], {
      signal: controller.signal,
    });

    // 等待子进程启动并写入 PID 文件后再触发取消。
    const deadline = Date.now() + 5_000;
    while (!existsSync(pidFile) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(existsSync(pidFile)).toBe(true);
    const childPid = Number(readFileSync(pidFile, 'utf8').trim());
    expect(Number.isInteger(childPid) && childPid > 0).toBe(true);
    expect(isProcessAlive(childPid)).toBe(true);

    controller.abort();
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    // 函数 reject 时子进程必须已完成退出回收，严禁残留孤儿进程。
    expect(isProcessAlive(childPid)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    '并发关键帧提取在取消或部分失败时终止并回收所有在途子进程且不留临时文件',
    async () => {
      const dir = createTempDir('lt-ma-concurrent-');
      const sourcePath = join(dir, 'fake-source.mp4');
      writeFileSync(sourcePath, 'fake video');
      const pidDir = join(dir, 'pids');
      const outDir = join(dir, 'out');
      const fakeFfmpeg = join(dir, 'fake-ffmpeg.mjs');

      // 假 FFmpeg：登记自身 PID；若参数要求失败（-ss 1.500000）则短暂延迟后报错退出，否则挂起等待终止。
      writeFileSync(
        fakeFfmpeg,
        [
          `#!${process.execPath}`,
          `import { existsSync, mkdirSync, writeFileSync } from 'node:fs';`,
          `import { join } from 'node:path';`,
          `const pidDir = ${JSON.stringify(pidDir)};`,
          `mkdirSync(pidDir, { recursive: true });`,
          `writeFileSync(join(pidDir, String(process.pid)), String(process.pid));`,
          `const fail = existsSync(join(pidDir,'..','fail'));`,
          `const ssIndex = process.argv.indexOf('-ss');`,
          `const ssVal = ssIndex >= 0 ? process.argv[ssIndex + 1] : '';`,
          `if (fail && (ssVal === '1.500000' || ssVal === '1.000000')) {`,
          `  setTimeout(() => { console.error('simulated decode failure'); process.exit(1); }, 80);`,
          `} else {`,
          `  setInterval(() => {}, 1000);`,
          `}`,
        ].join('\n'),
      );
      chmodSync(fakeFfmpeg, 0o755);

      const shots = [0, 1, 2, 3, 4, 5].map((index) => ({
        index,
        startTick: index * TICKS_PER_SECOND,
        endTick: (index + 1) * TICKS_PER_SECOND,
        score: index === 0 ? 0 : 20,
      }));

      // 场景 A：并发 3 抽帧中途取消，3 个并发子进程全部回收。
      const controller = new AbortController();
      const abortRun = extractShotKeyframes(fakeFfmpeg, sourcePath, shots, {
        outputDir: outDir,
        concurrency: 3,
        signal: controller.signal,
      });

      const waitDeadline = Date.now() + 5_000;
      while ((!existsSync(pidDir) || readdirSync(pidDir).length < 3) && Date.now() < waitDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const spawnedPids = readdirSync(pidDir).map((name) => Number(name));
      expect(spawnedPids.length).toBeGreaterThanOrEqual(3);
      controller.abort();
      await expect(abortRun).rejects.toMatchObject({ name: 'AbortError' });
      for (const pid of spawnedPids) {
        expect(isProcessAlive(pid)).toBe(false);
      }
      expect(readdirSync(outDir)).toHaveLength(0);

      // 场景 B：其中一个镜头失败（fail-fast），其余并发在途子进程也必须立即被终止并回收。
      rmSync(pidDir, { recursive: true, force: true });
      writeFileSync(join(dir, 'fail'), '');
      await expect(
        extractShotKeyframes(fakeFfmpeg, sourcePath, shots, { outputDir: outDir, concurrency: 3 }),
      ).rejects.toBeInstanceOf(MediaAnalysisError);
      const failModePids = existsSync(pidDir)
        ? readdirSync(pidDir).map((name) => Number(name))
        : [];
      expect(failModePids.length).toBeGreaterThanOrEqual(2);
      for (const pid of failModePids) {
        expect(isProcessAlive(pid)).toBe(false);
      }
      expect(readdirSync(outDir)).toHaveLength(0);
    },
  );
});
