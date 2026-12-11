import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serialize } from 'node:v8';
import { promisify } from 'node:util';
import { ClipSchema, type WorkAudioMixConfig, type WorkDocument } from '@linetest/contracts';
import { executeWorkCommand } from '@linetest/core';
import { prepareWorkScenes } from '@linetest/scene-runtime';
import { expect, it } from 'vitest';
import { scheduleClip } from '../../renderer/features/preview/audio-schedule.js';
import { synthesizeBgmPreset } from '../bgm-synth.js';
import {
  audioArgs,
  audioInputs,
  planAudioInputs,
  sliceAudioInputsForWindow,
  uploadAudioClips,
  verifyFfmpegLicenseBanner,
} from '../media-exporter.js';
import { coreDomain } from '../ports.js';

function mixWork(
  options: {
    musicSolo?: boolean;
    voiceSolo?: boolean;
    voiceMuted?: boolean;
    audioMix?: WorkAudioMixConfig;
  } = {},
) {
  const work = coreDomain.create('混音验证', '16:9');
  if (options.audioMix) work.audioMix = options.audioMix;
  work.assets = [
    {
      id: 'music',
      sha256: 'a'.repeat(64),
      kind: 'audio',
      location: { kind: 'archived', path: 'assets/music.wav' },
      licenseStatus: 'owned',
      durationTicks: 16 * 60_000,
    },
    {
      id: 'voice',
      sha256: 'b'.repeat(64),
      kind: 'audio',
      location: { kind: 'archived', path: 'assets/voice.wav' },
      licenseStatus: 'owned',
      durationTicks: 60_000,
    },
  ];
  work.tracks = [
    { id: 'main', kind: 'main', title: '画面', solo: true, clips: [] },
    {
      id: 'audio',
      kind: 'audio',
      title: '音乐',
      gainDb: -4,
      solo: options.musicSolo,
      clips: [
        ClipSchema.parse({
          id: 'music',
          title: '音乐',
          range: { startTick: 30_000, endTick: 150_000 },
          activeTakeId: 'a',
          takes: [
            {
              id: 'a',
              label: '底乐',
              payload: {
                kind: 'media',
                stream: 'audio',
                assetId: 'music',
                sourceRange: { startTick: 15_000, endTick: 45_000 },
                playback: { mode: 'play', speed: 1, reverse: false, loop: true },
              },
            },
          ],
          effects: [
            {
              id: 'fade',
              kind: 'gain',
              gainDb: -6,
              range: { startTick: 0, endTick: 120_000 },
              fadeInTicks: 30_000,
              fadeOutTicks: 15_000,
            },
          ],
        }),
      ],
    },
    {
      id: 'voice',
      kind: 'voice',
      title: '旁白',
      gainDb: 3,
      muted: options.voiceMuted,
      solo: options.voiceSolo,
      clips: [
        ClipSchema.parse({
          id: 'voice',
          title: '旁白',
          range: { startTick: 90_000, endTick: 105_000 },
          activeTakeId: 'a',
          takes: [
            {
              id: 'a',
              label: '旁白',
              payload: { kind: 'narration', text: '旁白', words: [], assetId: 'voice' },
            },
          ],
        }),
      ],
    },
  ];
  return work;
}

function prepare(work: WorkDocument) {
  return prepareWorkScenes(work, coreDomain.resolve(work));
}

async function mixPlan(options?: Parameters<typeof mixWork>[0]) {
  const work = mixWork(options);
  return planAudioInputs(work, await prepare(work));
}

function audioFiles(plan: Awaited<ReturnType<typeof mixPlan>>, root = '') {
  return plan.map(({ asset, ...clip }) => ({ clip, path: join(root, asset.id + '.wav') }));
}

function filterGraph(args: string[]) {
  return args[args.indexOf('-filter_complex') + 1];
}

it('导出只混合可听轨，非声音轨独奏不影响发声，静音和非独奏旁白不参与闪避', async () => {
  const mixed = await mixPlan();
  expect(mixed.map(({ asset }) => asset.id)).toEqual(['music', 'voice']);
  expect(mixed[1]).toMatchObject({ trackGainDb: 3 });
  for (const options of [{ voiceMuted: true }, { musicSolo: true }]) {
    const plan = await mixPlan(options);
    expect(plan.map(({ asset }) => asset.id)).toEqual(['music']);
    expect(plan[0]).not.toHaveProperty('duckWindows');
  }
  expect((await mixPlan({ voiceSolo: true })).map(({ asset }) => asset.id)).toEqual(['voice']);
  const silent = await mixPlan({ voiceMuted: true, voiceSolo: true });
  expect(silent).toEqual([]);
  expect(audioArgs(audioFiles(silent), undefined)).toEqual(['-map', '0:v:0', '-an']);
});

it('FFmpeg 按源区间循环后准确裁长，并使用轨道增益、线性淡变及自定义闪避', async () => {
  const plan = await mixPlan({ audioMix: { duckingEnabled: true, duckingGainDb: -18 } });
  expect(plan[0]).toMatchObject({
    startSeconds: 0.5,
    durationSeconds: 2,
    sourceStartSeconds: 0.25,
    sourceDurationSeconds: 0.5,
    loop: true,
    trackGainDb: -4,
    duckGainDb: -18,
    gains: [
      { startSeconds: 0, endSeconds: 2, gainDb: -6, fadeInSeconds: 0.5, fadeOutSeconds: 0.25 },
    ],
    duckWindows: [{ startSeconds: 1.5, endSeconds: 1.75 }],
  });
  const graph = filterGraph(audioArgs(audioFiles(plan), undefined));
  expect(graph).toContain('atrim=start_sample=12000:end_sample=36000,asetpts=N/SR/TB');
  expect(graph).toContain(
    'aloop=loop=-1:size=24000,atrim=start_sample=0:end_sample=96000,asetpts=N/SR/TB',
  );
  expect(graph).toContain('val(0)');
  expect(graph).toContain('val(1)');
  expect(graph?.match(/:c=stereo/g)).toHaveLength(2);
  expect(graph).toContain('volume=-4dB');
  expect(graph).toContain('volume=3dB');
  expect(graph).toContain('min(clip((t-0)/0.5,0,1),clip((2-t)/0.25,0,1))');
  expect(graph).toContain('1-' + (1 - 10 ** (-18 / 20)) + '*clip');
  expect(graph).toContain('adelay=24000S:all=1');
  for (const audioMix of [
    { duckingEnabled: false, duckingGainDb: -18 },
    { duckingEnabled: true, duckingGainDb: 0 },
  ]) {
    const plan = await mixPlan({ audioMix });
    expect(plan[0]).not.toHaveProperty('duckWindows');
    expect(filterGraph(audioArgs(audioFiles(plan), undefined))?.match(/:c=same/g)).toHaveLength(1);
  }
});

const ffmpeg = process.env.LINETEST_TEST_AUDIO_FFMPEG;
const electron = process.env.LINETEST_TEST_AUDIO_ELECTRON;

function renderPcm(binary: string, args: string[]) {
  // 执行生产滤镜，绕过 AAC 的损耗和延迟以核对逐样本振幅。
  return execFileSync(binary, [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=s=16x16:d=0.04',
    ...args.slice(0, args.indexOf('-map')),
    '-map',
    '[mix]',
    '-c:a',
    'pcm_f32le',
    '-f',
    'f32le',
    '-',
  ]);
}

function pcmWav(
  channels: number,
  frames: number,
  sample: (frame: number, channel: number) => number,
) {
  const size = channels * frames * 2;
  const wav = Buffer.alloc(44 + size);
  wav.write('RIFF');
  wav.writeUInt32LE(36 + size, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(channels, 22);
  wav.writeUInt32LE(48_000, 24);
  wav.writeUInt32LE(48_000 * channels * 2, 28);
  wav.writeUInt16LE(channels * 2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(size, 40);
  for (let i = 0; i < frames; i++)
    for (let ch = 0; ch < channels; ch++)
      wav.writeInt16LE(sample(i, ch), 44 + (i * channels + ch) * 2);
  return wav;
}

async function expectWebCodecsPcm(
  root: string,
  inputs: Awaited<ReturnType<typeof audioInputs>>,
  duckGainDb: number,
  ffmpegPcm: Buffer,
) {
  if (!electron) return;
  const manifest = join(root, 'offscreen-input.bin');
  const result = join(root, 'offscreen-pcm.bin');
  const html = fileURLToPath(
    new URL('../../../out/renderer/offscreen/index.html', import.meta.url),
  );
  const preload = fileURLToPath(new URL('../../../out/preload/offscreen.cjs', import.meta.url));
  const packets: unknown[][] = [];
  // 记录生产上传器产生的二进制消息，再通过真实 Electron 预加载桥逐个回放。
  await uploadAudioClips(
    inputs,
    async (method, ...args) => {
      packets.push(structuredClone([method, ...args]));
    },
    new AbortController().signal,
  );
  const expectedDecodes = new Set(inputs.map((input) => input.path)).size;
  writeFileSync(
    manifest,
    serialize({ packets, duckGainDb, html, preload, result, expectedDecodes }),
  );
  const script = join(root, 'offscreen-audio.cjs');
  writeFileSync(
    script,
    `
    const { app, BrowserWindow, ipcMain } = require('electron');
    const { readFileSync, writeFileSync } = require('node:fs');
    const { deserialize } = require('node:v8');
    const { dirname } = require('node:path');
    const manifest = process.argv.at(-1);
    const { html, preload, result, packets, duckGainDb, expectedDecodes } = deserialize(readFileSync(manifest));
    app.setPath('userData', dirname(manifest));
    app.whenReady().then(async () => {
      const window = new BrowserWindow({ show: false, webPreferences: { preload, sandbox: true, backgroundThrottling: false } });
      await window.loadFile(html);
      const page = window.webContents;
      let nextId = 0;
      const call = (method, ...args) => new Promise((resolve, reject) => {
        const id = ++nextId;
        ipcMain.once('linetest:offscreen:reply', (_, reply) => {
          if (reply.ok && reply.id === id) resolve(reply.value);
          else reject(new Error(reply.error || '回执编号错误'));
        });
        page.send('linetest:offscreen:call', { id, method, args });
      });
      const png = await page.executeJavaScript('(' + String(() => {
        let mixed;
        let decodes = 0;
        const decode = OfflineAudioContext.prototype.decodeAudioData;
        OfflineAudioContext.prototype.decodeAudioData = function (bytes) {
          decodes++;
          return decode.call(this, bytes);
        };
        const render = OfflineAudioContext.prototype.startRendering;
        OfflineAudioContext.prototype.startRendering = async function () {
          mixed = await render.call(this);
          return mixed;
        };
        window.readTestMix = () => {
          const output = new Float32Array(mixed.length * 2);
          const [left, right] = [mixed.getChannelData(0), mixed.getChannelData(1)];
          for (let i = 0; i < mixed.length; i++) {
            output[2 * i] = left[i];
            output[2 * i + 1] = right[i];
          }
          return { decodes, bytes: new Uint8Array(output.buffer) };
        };
        const canvas = document.createElement('canvas');
        canvas.width = 320;
        canvas.height = 180;
        return canvas.toDataURL().split(',')[1];
      }) + ')()');
      await call('encodeMp4WebCodecs', { widthPx: 320, heightPx: 180, fpsNumerator: 10,
        fpsDenominator: 1, totalFrames: 25, hasAudio: true, duckGainDb });
      await call('addVideoFrame', 0, png);
      for (let index = 1; index < 25; index++) await call('addVideoFrame', index);
      for (const packet of packets) await call(...packet);
      if (!await call('finishMp4')) throw new Error('离屏编码未产出混音');
      const { bytes, decodes } = await page.executeJavaScript('window.readTestMix()');
      if (decodes !== expectedDecodes) throw new Error('实际解码次数 ' + decodes + '，预期 ' + expectedDecodes);
      writeFileSync(result, bytes);
      app.exit(0);
    }).catch(error => { console.error(error); app.exit(1); });
  `,
  );
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  await promisify(execFile)(electron, [script, manifest], {
    env,
    timeout: 20_000,
    killSignal: 'SIGKILL',
  });
  const webCodecs = readFileSync(result);
  expect(webCodecs.length).toBe(ffmpegPcm.length);
  let maxError = 0;
  let maxOffset = 0;
  for (let offset = 0; offset < ffmpegPcm.length; offset += 4) {
    const delta = Math.abs(webCodecs.readFloatLE(offset) - ffmpegPcm.readFloatLE(offset));
    if (!Number.isFinite(delta)) throw Error('离屏混音产生非有限样本');
    if (delta > maxError) {
      maxError = delta;
      maxOffset = offset;
    }
  }
  // PCM16 正样本的解码归一化基准分别为 32767 和 32768，混音允许一个 PCM16 量化步长。
  expect(
    maxError,
    `误差最大处为第 ${Math.floor(maxOffset / 8)} 帧，第 ${((maxOffset / 4) % 2) + 1} 声道`,
  ).toBeLessThan(1 / 32_768);
}

it.skipIf(!ffmpeg)('实际 FFmpeg 输出保留双声道，在多次循环中匹配各区间振幅与样本总数', async () => {
  if (!ffmpeg) return;
  verifyFfmpegLicenseBanner(execFileSync(ffmpeg, ['-version'], { encoding: 'utf8' }));
  const root = mkdtempSync(join(tmpdir(), 'lt-wave1c-audio-'));
  try {
    const { wav } = synthesizeBgmPreset('tech_pulse');
    writeFileSync(join(root, 'music.wav'), wav);
    const silent = Buffer.from(wav);
    silent.fill(0, 44);
    writeFileSync(join(root, 'voice.wav'), silent);
    const plan = await mixPlan({ audioMix: { duckingEnabled: true, duckingGainDb: -18 } });
    const args = audioArgs(audioFiles(plan, root), undefined);
    const pcm = renderPcm(ffmpeg, args);
    expect(pcm.length).toBe(2.5 * 48_000 * 8);
    const duck = 10 ** (-18 / 20);
    for (const [frame, fade, voiceFactor] of [
      [6000, 0, 1],
      [30001, 6001 / 24000, 1],
      [48031, 1, 1],
      [72031, 1, 1 - ((1 - duck) * 31) / 1920],
      [75531, 1, duck],
      [84031, 1, duck + ((1 - duck) * 31) / 7680],
      [90031, 1, duck + ((1 - duck) * 6031) / 7680],
      [114031, 5969 / 12000, 1],
    ] as const) {
      for (const channel of [0, 1]) {
        const sourceFrame = 12000 + (Math.max(0, frame - 24000) % 24000);
        const dry = wav.readInt16LE(44 + sourceFrame * 4 + channel * 2) / 32768;
        const expected = frame < 24000 ? 0 : dry * fade * voiceFactor * 10 ** (-10 / 20);
        expect(pcm.readFloatLE((frame * 2 + channel) * 4)).toBeCloseTo(expected, 6);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.skipIf(!ffmpeg).each([undefined, 60_000, 'ffmpeg'] as const)(
  '实际 FFmpeg 将 0.5 单声道原幅复制到左右，按解码 EOF 闪避（%s）',
  async (registeredDuration) => {
    if (!ffmpeg) return;
    verifyFfmpegLicenseBanner(execFileSync(ffmpeg, ['-version'], { encoding: 'utf8' }));
    const root = mkdtempSync(join(tmpdir(), 'lt-audio-voice-'));
    try {
      const work = mixWork({ audioMix: { duckingEnabled: true, duckingGainDb: -12 } });
      const [music, voice] = work.assets;
      const [musicTrack, voiceTrack] = work.tracks.slice(1);
      const bgm = musicTrack?.clips[0];
      if (!music || !voice || !musicTrack || !voiceTrack || !bgm) throw Error('缺少混音夹具');
      const voiceFile = registeredDuration === 'ffmpeg' ? 'voice.bin' : 'voice.wav';
      voice.durationTicks = typeof registeredDuration === 'number' ? registeredDuration : undefined;
      voice.location = { kind: 'archived', path: 'assets/' + voiceFile };
      delete musicTrack.gainDb;
      delete voiceTrack.gainDb;
      bgm.effects = [];
      mkdirSync(join(root, 'assets'));
      writeFileSync(
        join(root, 'assets/music.wav'),
        pcmWav(2, 48_000, (_, ch) => (ch ? -8192 : 4096)),
      );
      writeFileSync(
        join(root, 'assets', voiceFile),
        pcmWav(1, 6_000, () => 16_384),
      );
      const inputs = await audioInputs(
        work,
        await prepare(work),
        root,
        new AbortController().signal,
        {
          command: ffmpeg,
          env: process.env,
          source: 'configured',
        },
      );
      expect(inputs[0]?.clip.duckWindows).toEqual([{ startSeconds: 1.5, endSeconds: 1.625 }]);
      const pcm = renderPcm(ffmpeg, audioArgs(inputs, undefined));
      const floor = 10 ** (-12 / 20);
      for (const [frame, voiceLevel, duck] of [
        [65_000, 0, 1],
        [72_000, 0.5, 1],
        [76_800, 0.5, floor],
        [78_000, 0, floor],
        [81_840, 0, (floor + 1) / 2],
        [86_000, 0, 1],
      ] as const) {
        expect(pcm.readFloatLE(frame * 8)).toBeCloseTo(voiceLevel + 0.125 * duck, 6);
        expect(pcm.readFloatLE(frame * 8 + 4)).toBeCloseTo(voiceLevel - 0.25 * duck, 6);
      }
      if (registeredDuration === undefined)
        await expectWebCodecsPcm(
          root,
          await audioInputs(work, await prepare(work), root, new AbortController().signal),
          -12,
          pcm,
        );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  25_000,
);

it.skipIf(!ffmpeg)(
  '实际 FFmpeg 在早于登记时长的源尾循环，拆分和左裁仍与预览定位相同',
  async () => {
    if (!ffmpeg) return;
    verifyFfmpegLicenseBanner(execFileSync(ffmpeg, ['-version'], { encoding: 'utf8' }));
    const root = mkdtempSync(join(tmpdir(), 'lt-audio-loop-'));
    try {
      const work = mixWork({ voiceMuted: true });
      const track = work.tracks.find(({ id }) => id === 'audio');
      const bgm = track?.clips[0];
      if (!track || !bgm) throw Error('缺少配乐');
      delete track.gainDb;
      bgm.effects = [];
      mkdirSync(join(root, 'assets'));
      const sample = (frame: number, ch: number) => (ch ? -1 : 1) * (frame % 7919);
      writeFileSync(join(root, 'assets/music.wav'), pcmWav(2, 28_800, sample));
      const signal = new AbortController().signal;
      const input = async (doc: WorkDocument) => audioInputs(doc, await prepare(doc), root, signal);
      const unsplit = renderPcm(ffmpeg, audioArgs(await input(work), undefined));
      // 素材、播放头和片段在同一 48 kHz 网格上对齐，包括落在样本之间的切点。
      const atTick = 82_501;
      const split = executeWorkCommand(work, {
        type: 'split_clip',
        clipId: 'music',
        newClipId: 'right',
        atTick,
      });
      const trimmed = executeWorkCommand(work, {
        type: 'trim_clip',
        clipId: 'music',
        range: { startTick: atTick, endTick: 102_000 },
      });
      const splitInputs = await input(split);
      expect(renderPcm(ffmpeg, audioArgs(splitInputs, undefined))).toEqual(unsplit);
      const shortInputs = await input(trimmed);
      const [short] = shortInputs;
      if (!short) throw Error('缺少裁剪音频');
      expect(short.clip.durationSeconds).toBeLessThan(short.clip.sourceDurationSeconds);
      const args = audioArgs(shortInputs, undefined);
      expect(filterGraph(args)).toContain(
        'aloop=loop=-1:size=24000,atrim=start_sample=42001:end_sample=57600',
      );
      const actual = renderPcm(ffmpeg, args);
      const startFrame = 66_001;
      expect(actual.length).toBe(81_600 * 8);
      expect(actual.subarray(startFrame * 8)).toEqual(
        unsplit.subarray(startFrame * 8, actual.length),
      );
      const preview = scheduleClip(short.clip, short.clip.startSeconds, 0.6);
      expect(preview?.offset).toBe(20_401 / 48_000);
      expect(actual.readFloatLE(startFrame * 8)).toBe(sample(20_401, 0) / 32_768);
      expect(actual.readFloatLE((startFrame + 8_399) * 8)).toBe(sample(12_000, 0) / 32_768);
      await expectWebCodecsPcm(root, splitInputs, 0, unsplit);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  25_000,
);

it.skipIf(!ffmpeg)(
  '共享原声的两段旁白按源样本混音，闪避分别止于取段末尾和解码末尾',
  async () => {
    if (!ffmpeg) return;
    const root = mkdtempSync(join(tmpdir(), 'lt-voice-slices-'));
    try {
      const work = mixWork({ audioMix: { duckingEnabled: true, duckingGainDb: -12 } });
      const [, musicTrack, voiceTrack] = work.tracks;
      const voice = work.assets[1];
      const music = musicTrack?.clips[0];
      if (!musicTrack || !voiceTrack || !voice || !music) throw Error('缺少混音夹具');
      voice.durationTicks = 120_000;
      delete musicTrack.gainDb;
      delete voiceTrack.gainDb;
      music.effects = [];
      voiceTrack.clips = [7_500, 90_000].map((sourceStart, i) => {
        const startTick = 30_000 + i * 60_000;
        return ClipSchema.parse({
          id: 'slice-' + i,
          title: '原声切片',
          activeTakeId: 'a',
          range: { startTick, endTick: startTick + 30_000 },
          takes: [
            {
              id: 'a',
              label: '口播',
              payload: {
                kind: 'narration',
                assetId: voice.id,
                words: [],
                text: '口播',
                sourceRange: {
                  startTick: sourceStart,
                  endTick: sourceStart + (i ? 30_000 : 15_000),
                },
              },
            },
          ],
        });
      });
      mkdirSync(join(root, 'assets'));
      // 左声道只放旁白，右声道只放底乐，分别核对取段内容及闪避振幅。
      const sample = (frame: number) => {
        const hz = frame < 18_000 ? 440 : frame >= 72_000 ? 880 : 0;
        return Math.round(4096 * Math.sin((2 * Math.PI * hz * frame) / 48_000));
      };
      writeFileSync(
        join(root, 'assets/music.wav'),
        pcmWav(2, 48_000, (_, ch) => (ch ? 8192 : 0)),
      );
      writeFileSync(
        join(root, 'assets/voice.wav'),
        pcmWav(2, 84_000, (frame, ch) => (ch ? 0 : sample(frame))),
      );
      const prepared = await prepare(work);
      const plan = planAudioInputs(work, prepared);
      expect(plan.slice(1)).toMatchObject([
        { sourceStartSeconds: 0.125, sourceDurationSeconds: 0.25, voice: true },
        { sourceStartSeconds: 1.5, sourceDurationSeconds: 0.5, voice: true },
      ]);
      expect(plan.slice(1).map((clip) => scheduleClip(clip, 0, 1.75))).toMatchObject([
        { start: 0.5, offset: 0.125, duration: 0.25 },
        { start: 1.5, offset: 1.5, duration: 0.25 },
      ]);
      const signal = new AbortController().signal;
      const inputs = await audioInputs(work, prepared, root, signal, {
        command: ffmpeg,
        source: 'configured',
        env: process.env,
      });
      expect(inputs[0]?.clip.duckWindows).toEqual([
        { startSeconds: 0.5, endSeconds: 0.75 },
        { startSeconds: 1.5, endSeconds: 1.75 },
      ]);
      const pcm = renderPcm(ffmpeg, audioArgs(inputs, undefined));
      expect(pcm.length).toBe(120_000 * 8);
      for (let frame = 0; frame < 120_000; frame++) {
        const value =
          frame >= 24_000 && frame < 36_000
            ? sample(frame - 18_000)
            : frame >= 72_000 && frame < 84_000
              ? sample(frame)
              : 0;
        const actual = pcm.readFloatLE(frame * 8);
        if (actual !== value / 32_768) expect(actual, '旁白样本 ' + frame).toBe(value / 32_768);
      }
      const floor = 10 ** (-12 / 20);
      for (const [frame, gain] of [
        [28_000, floor],
        [39_840, (floor + 1) / 2],
        [48_000, 1],
        [76_000, floor],
        [87_840, (floor + 1) / 2],
        [96_000, 1],
      ] as const)
        expect(pcm.readFloatLE(frame * 8 + 4)).toBeCloseTo(0.25 * gain, 6);
      await expectWebCodecsPcm(root, await audioInputs(work, prepared, root, signal), -12, pcm);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  25_000,
);

it.skipIf(!ffmpeg)(
  '原声尾部可拉回，非整样本切点前后 PCM 连续且共享录音仅上传解码一次',
  async () => {
    if (!ffmpeg) return;
    const root = mkdtempSync(join(tmpdir(), 'lt-voice-sample-cut-'));
    try {
      const work = mixWork({ voiceSolo: true });
      const track = work.tracks.find((t) => t.kind === 'voice');
      const voice = track?.clips[0];
      const payload = voice?.takes[0]?.payload;
      const asset = work.assets.find((a) => a.id === 'voice');
      if (!track || !voice || payload?.kind !== 'narration' || !asset) throw Error('缺少旁白夹具');
      delete track.gainDb;
      const endTick = 150_000;
      voice.range = { startTick: 0, endTick };
      const sample = (i: number) => (i % 8_191) + 1;
      const wav = pcmWav(1, 1_100_000, sample);
      asset.durationTicks = 1_375_000;
      mkdirSync(join(root, 'assets'));
      writeFileSync(join(root, asset.location.path), wav);
      const signal = new AbortController().signal;
      const input = async (doc: WorkDocument) => audioInputs(doc, await prepare(doc), root, signal);
      const render = async (doc: WorkDocument) =>
        renderPcm(ffmpeg, audioArgs(await input(doc), undefined));
      for (const origin of [0, 1]) {
        if (origin) payload.sourceRange = { startTick: origin, endTick: origin + endTick };
        const whole = await render(work);
        expect(whole.length).toBe(120_000 * 8);
        const trim = (doc: WorkDocument, end: number) =>
          executeWorkCommand(doc, {
            type: 'trim_clip',
            clipId: voice.id,
            range: { startTick: 0, endTick: end },
          });
        expect((await render(trim(trim(work, 30_002), endTick))).equals(whole)).toBe(true);
        const split = executeWorkCommand(work, {
          type: 'split_clip',
          clipId: voice.id,
          atTick: 30_002,
          newClipId: 'right',
        });
        const inputs = await input(split);
        const plans = inputs.map(({ clip }) => scheduleClip(clip, 0));
        expect(Math.ceil((plans[0]?.duration ?? 0) * 48_000)).toBe(24_002);
        const right = plans[1];
        if (!right) throw Error('缺少切点后的旁白计划');
        expect(right.start).toBe(24_002 / 48_000);
        expect(right.offset).toBe((origin + 24_002) / 48_000);
        const pcm = renderPcm(ffmpeg, audioArgs(inputs, undefined));
        expect(pcm.equals(whole)).toBe(true);
        expect(pcm.readFloatLE(24_002 * 8)).toBe(sample(origin + 24_002) / 32_768);
        // 窗口从切点前两刻度开始，左段最后两个样本仍属于这次区间导出。
        for (const start of [0.5, (7 * 1001) / 30_000]) {
          const window = sliceAudioInputsForWindow(inputs, start, 1);
          const expected = whole.subarray(Math.round(start * 48_000) * 8, 48_000 * 8);
          expect(renderPcm(ffmpeg, audioArgs(window, undefined)).equals(expected)).toBe(true);
        }
        if (origin) {
          const chunks: Uint8Array[] = [];
          const ids: number[] = [];
          await uploadAudioClips(
            inputs,
            async (method, ...args) => {
              if (method === 'loadAudioSourceChunk' && args[2] instanceof Uint8Array)
                chunks.push(args[2].slice());
              if (method === 'addAudioClip' && typeof args[1] === 'number') ids.push(args[1]);
            },
            signal,
          );
          expect(chunks.map((c) => c.byteLength)).toEqual([
            2 * 1024 * 1024,
            wav.length - 2 * 1024 * 1024,
          ]);
          expect(Buffer.concat(chunks).equals(wav)).toBe(true);
          expect(ids).toEqual([0, 0]);
          await expectWebCodecsPcm(root, inputs, 0, pcm);
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  25_000,
);
