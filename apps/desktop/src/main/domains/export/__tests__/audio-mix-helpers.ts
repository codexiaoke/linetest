import { execFile, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { serialize } from 'node:v8';
import { ClipSchema, type WorkAudioMixConfig, type WorkDocument } from '@linetest/contracts';
import { prepareWorkScenes } from '@linetest/scene-runtime';
import { expect } from 'vitest';
import { coreDomain } from '../../../infra/ports.js';
import { audioInputs, planAudioInputs, uploadAudioClips } from '../media-exporter.js';

export const testAudioFfmpeg = process.env.LINETEST_TEST_AUDIO_FFMPEG;
export const testAudioElectron = process.env.LINETEST_TEST_AUDIO_ELECTRON;

export function mixWork(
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

export function prepare(work: WorkDocument) {
  return prepareWorkScenes(work, coreDomain.resolve(work));
}

export async function mixPlan(options?: Parameters<typeof mixWork>[0]) {
  const work = mixWork(options);
  return planAudioInputs(work, await prepare(work));
}

export function audioFiles(plan: Awaited<ReturnType<typeof mixPlan>>, root = '') {
  return plan.map(({ asset, ...clip }) => ({ clip, path: join(root, asset.id + '.wav') }));
}

export function filterGraph(args: string[]) {
  return args[args.indexOf('-filter_complex') + 1];
}

export function renderPcm(binary: string, args: string[]) {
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

export function pcmWav(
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
  for (let i = 0; i < frames; i++) {
    for (let ch = 0; ch < channels; ch++) {
      wav.writeInt16LE(sample(i, ch), 44 + (i * channels + ch) * 2);
    }
  }
  return wav;
}

export async function expectWebCodecsPcm(
  root: string,
  inputs: Awaited<ReturnType<typeof audioInputs>>,
  duckGainDb: number,
  ffmpegPcm: Buffer,
) {
  if (!testAudioElectron) return;
  const manifest = join(root, 'offscreen-input.bin');
  const result = join(root, 'offscreen-pcm.bin');
  const html = fileURLToPath(
    new URL('../../../../../out/renderer/offscreen/index.html', import.meta.url),
  );
  const preload = fileURLToPath(
    new URL('../../../../../out/preload/offscreen.cjs', import.meta.url),
  );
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
  await promisify(execFile)(testAudioElectron, [script, manifest], {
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
