import { nodeExecutable } from '../../../__tests__/fixtures/node-executable.js';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { normalizeMixedAudio } from '../../../../offscreen/audio-loudness.js';
import { verifyExportArtifact } from '../export-verify.js';
import { measureMix } from '../video/mix-loudness.js';
import { audioArgs, exportWorkToMp4 } from '../media-exporter.js';
import { mixWork, pcmWav, renderPcm, testAudioFfmpeg as ffmpeg } from './audio-mix-helpers.js';
import {
  banner,
  clip,
  createTempTracker,
  fakeFfmpeg,
  png,
  preset,
  staticScene,
} from './export-test-helpers.js';

const tracker = createTempTracker('lt-loudness-');
afterEach(() => tracker.cleanup());
const rate = 48000;
const sine = (hz: number, i: number) => Math.sin((2 * Math.PI * hz * i) / rate);

function fixture(root: string) {
  const work = mixWork({ audioMix: { duckingEnabled: false, duckingGainDb: -10 } });
  mkdirSync(join(root, 'assets'));
  writeFileSync(
    join(root, 'assets/music.wav'),
    pcmWav(1, rate * 10, (i) => 160 * sine(440, i) + 90 * sine(660, i)),
  );
  // 用带包络的谐波模拟中间 4 秒人声，叠一个短峰检验限幅器，不把整段人声压低。
  writeFileSync(
    join(root, 'assets/voice.wav'),
    pcmWav(1, rate * 4, (i) => {
      if (i === rate * 2) return 32000;
      return (
        (0.7 + 0.3 * sine(4, i)) * (4200 * sine(180, i) + 1800 * sine(360, i) + 1200 * sine(540, i))
      );
    }),
  );
  for (const asset of work.assets) asset.durationTicks = asset.id === 'music' ? 600000 : 240000;
  work.tracks = [
    { id: 'main', title: '画面', kind: 'main', clips: [clip('still', staticScene, 0, 600000)] },
    {
      id: 'music',
      title: '音乐',
      kind: 'audio',
      clips: [clip('music', { kind: 'media', stream: 'audio', assetId: 'music' }, 0, 600000)],
    },
    {
      id: 'voice',
      title: '旁白',
      kind: 'voice',
      clips: [
        clip(
          'voice',
          { kind: 'narration', text: '旁白', assetId: 'voice', words: [] },
          180000,
          420000,
        ),
      ],
    },
  ];
  return work;
}

function rmsDb(pcm: Buffer, start: number, end: number) {
  let energy = 0;
  for (let i = start * rate; i < end * rate; i++) energy += pcm.readInt16LE(i * 2) ** 2;
  return 10 * Math.log10(energy / ((end - start) * rate * 32768 ** 2));
}

it.skipIf(!ffmpeg)(
  'FFmpeg 整片固定增益，片头片尾的同一轻音乐相差小于 1 dB，瞬时峰值不牺牲目标响度',
  async () => {
    if (!ffmpeg) return;
    const root = tracker.temporary();
    const output = await exportWorkToMp4(
      fixture(root),
      root,
      {
        ...preset,
        widthPx: 128,
        heightPx: 72,
        fps: { numerator: 10, denominator: 1 },
        normalizeLoudness: true,
      },
      {
        signal: new AbortController().signal,
        ffmpegPath: ffmpeg,
        motionBlur: false,
        rasterizer: () => ({
          capture: async () => png,
          captureRaw: async () => Buffer.alloc(128 * 72 * 4, 127),
          dispose() {},
        }),
      },
    );
    const pcm = execFileSync(ffmpeg, [
      '-v',
      'error',
      '-i',
      output,
      '-map',
      '0:a:0',
      '-ac',
      '1',
      '-f',
      's16le',
      '-',
    ]);
    const metrics = await verifyExportArtifact(output, {
      ffmpegPath: ffmpeg,
      expectAudio: true,
      targetLufs: -16,
    });
    const intro = rmsDb(pcm, 0, 3);
    const outro = rmsDb(pcm, 7, 10);
    const report = JSON.stringify({ intro, outro, metrics });
    expect(Math.abs(intro - outro), report).toBeLessThan(1);
    expect(Math.abs((metrics?.lufs ?? 0) + 16), report).toBeLessThanOrEqual(1);
    expect(metrics?.truePeakDb, report).toBeLessThanOrEqual(-1.5);
    expect(metrics?.durationDriftMs, report).toBeLessThanOrEqual(1024 / 48);
  },
);

it('WebCodecs 回退路径对前后底乐及中间人声施加相同增益', () => {
  const samples = new Float32Array(1000).fill(0.003);
  samples.fill(0.1, 300, 700);
  normalizeMixedAudio(
    { length: samples.length, numberOfChannels: 1, sampleRate: 100, getChannelData: () => samples },
    -16,
  );
  expect(samples[0]).toBe(samples.at(-1));
  expect((samples[0] ?? 0) / 0.003).toBeCloseTo((samples[500] ?? 0) / 0.1, 6);
  expect(samples[500]).toBeGreaterThan(0.1);
});

function toneInput(root: string, seconds: number, amplitude: number) {
  const path = join(root, 'tone.wav');
  writeFileSync(
    path,
    pcmWav(1, seconds * rate, (i) => amplitude * sine(1000, i)),
  );
  return [
    {
      path,
      clip: {
        startSeconds: 0,
        durationSeconds: seconds,
        sourceStartSeconds: 0,
        sourceDurationSeconds: seconds,
        voice: true,
        gains: [],
      },
    },
  ];
}

it.skipIf(!ffmpeg).each([
  [1, 0, false],
  [1, 10, false],
  [0.1, 500, false],
  [0.1, 32000, true],
] as const)(
  '独立混音 %s 秒、PCM 振幅 %s，静音或短音不放大，必要时限幅 %s',
  async (seconds, amplitude, limitPeak) => {
    if (!ffmpeg) return;
    const inputs = toneInput(tracker.temporary(), seconds, amplitude);
    const adjustment = await measureMix(
      { command: ffmpeg, source: 'env', env: process.env },
      inputs,
      {
        targetLufs: -16,
        signal: new AbortController().signal,
      },
    );
    expect(adjustment).toEqual({ gainDb: 0, limitPeak });
    const pcm = renderPcm(ffmpeg, audioArgs(inputs, adjustment));
    expect(pcm.length).toBe(seconds * rate * 8);
    if (!limitPeak) expect(pcm).toEqual(renderPcm(ffmpeg, audioArgs(inputs, undefined)));
    else {
      // 前瞻限幅必须补偿延迟，开头与末尾的同相位波峰都要保留。
      for (const i of [12, seconds * rate - 36]) {
        expect(pcm.readFloatLE(i * 8)).toBeGreaterThan(0.7);
        expect(pcm.readFloatLE(i * 8)).toBeLessThan(10 ** (-1.5 / 20));
      }
    }
  },
);

function scanFixture(root: string, mode: 'wait' | 'error' | 'invalid' | 'silence') {
  const path = nodeExecutable(root, 'ffmpeg');
  writeFileSync(
    path,
    `#!${process.execPath}
const fs = require('node:fs');
const args=process.argv.slice(2);
if(args.includes('-version'))console.log(${JSON.stringify(banner)});
else if(args.some(arg=>arg.includes('ebur128=peak=true'))){
  fs.writeFileSync(${JSON.stringify(join(root, 'scan.pid'))},String(process.pid));
  const mode=${JSON.stringify(mode)};
  if(mode==='wait')setInterval(()=>{},1000);
  if(mode==='error'){console.error('bad mix');process.exitCode=2;}
  if(mode==='invalid')console.error('Summary: I: -23 LUFS');
  if(mode==='silence')console.error('Summary: I: -inf LUFS Peak: -inf dBFS');
}else process.exitCode=1;
`,
    { mode: 0o700 },
  );
  return path;
}

it.each(['error', 'invalid', 'wait'] as const)(
  '整片测量 %s 时停止子进程，保留旧成片且不遗留临时文件',
  async (mode) => {
    const root = tracker.temporary();
    const controller = new AbortController();
    const heartbeat = vi.fn();
    const outputPath = join(root, 'exports', 'out.mp4');
    mkdirSync(join(root, 'exports'));
    writeFileSync(outputPath, 'previous');
    const result = exportWorkToMp4(
      fixture(root),
      root,
      { ...preset, normalizeLoudness: true },
      {
        outputPath,
        signal: controller.signal,
        heartbeat,
        ffmpegPath: scanFixture(root, mode),
        rasterizer: () => {
          throw new Error('测量失败后不应启动光栅化');
        },
      },
    );
    if (mode === 'wait') {
      const pidFile = join(root, 'scan.pid');
      try {
        await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true), { timeout: 10000 });
        expect(heartbeat).toHaveBeenCalled();
      } finally {
        controller.abort(new Error('取消响度测量'));
      }
      await expect(result).rejects.toThrow('取消响度测量');
      expect(() => process.kill(Number(readFileSync(pidFile, 'utf8')), 0)).toThrow();
    } else {
      await expect(result).rejects.toThrow(mode === 'error' ? 'bad mix' : '未返回完整');
    }
    expect(readdirSync(join(root, 'exports'))).toEqual(['out.mp4']);
    expect(readFileSync(outputPath, 'utf8')).toBe('previous');
  },
);

it('测量结果为负无穷时原样保留混音，显式省略目标或无音轨时不启动测量', async () => {
  const root = tracker.temporary();
  const binary = {
    command: scanFixture(root, 'silence'),
    source: 'env' as const,
    env: process.env,
  };
  const inputs = toneInput(root, 1, 0);
  const signal = new AbortController().signal;
  const heartbeat = vi.fn();
  const options = { signal, heartbeat, targetLufs: -16 };
  expect(await measureMix(binary, [], options)).toBeUndefined();
  expect(await measureMix(binary, inputs, { ...options, targetLufs: undefined })).toBeUndefined();
  expect(existsSync(join(root, 'scan.pid'))).toBe(false);
  expect(heartbeat).not.toHaveBeenCalled();
  expect(await measureMix(binary, inputs, options)).toEqual({ gainDb: 0, limitPeak: false });
  expect(heartbeat).toHaveBeenCalled();
});

it('精华版拼接后按实际导出窗测量一次，BGRA 回退 PNG 复用整片增益', async () => {
  const root = tracker.temporary();
  const work = fixture(root);
  work.cuts = [
    {
      id: 'short',
      title: '两段',
      segments: [
        { startTick: 0, endTick: 120000 },
        { startTick: 240000, endTick: 480000 },
      ],
    },
  ];
  const raw = vi.fn(async () => Buffer.alloc(1));
  const output = await exportWorkToMp4(
    work,
    root,
    { ...preset, fps: { numerator: 10, denominator: 1 }, normalizeLoudness: true },
    {
      ffmpegPath: fakeFfmpeg(root, false),
      cutId: 'short',
      clipWindow: { startFrame: 10, endFrame: 40 },
      signal: new AbortController().signal,
      motionBlur: false,
      rasterizer: () => ({ capture: async () => png, captureRaw: raw, dispose() {} }),
    },
  );
  expect(raw).toHaveBeenCalled();
  const scans = readFileSync(join(root, 'measure'), 'utf8').trim().split('\n');
  expect(scans).toHaveLength(1);
  const args = JSON.parse(scans[0] ?? '[]') as string[];
  const encoded = JSON.parse(readFileSync(output, 'utf8')) as { args: string[]; frames: number };
  expect(encoded.frames).toBe(30);
  const graph = (argv: string[]) => argv[argv.indexOf('-filter_complex') + 1] ?? '';
  const measured = graph(args);
  expect(measured).toContain(
    'amix=inputs=3:normalize=0,apad=whole_len=144000,atrim=end_sample=144000',
  );
  expect(graph(encoded.args)).toBe(
    measured
      .replace(/\[(\d+):a:0\]/g, (_, i: string) => '[' + (Number(i) + 1) + ':a:0]')
      .replace('ebur128=peak=true:framelog=verbose', 'volume=8dB'),
  );
});
