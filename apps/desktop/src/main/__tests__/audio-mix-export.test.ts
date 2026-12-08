import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClipSchema, type WorkAudioMixConfig } from '@linetest/contracts';
import { prepareWorkScenes } from '@linetest/scene-runtime';
import { expect, it } from 'vitest';
import { synthesizeBgmPreset } from '../bgm-synth.js';
import { audioArgs, planAudioInputs, verifyFfmpegLicenseBanner } from '../media-exporter.js';
import { coreDomain } from '../ports.js';

async function mixPlan(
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
  const scene = await prepareWorkScenes(work, coreDomain.resolve(work));
  return planAudioInputs(work, scene);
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
  expect(graph).toContain(
    'atrim=start_sample=12000:end_sample=36000,asetpts=PTS-STARTPTS,aloop=loop=-1:size=24000,atrim=end_sample=96000',
  );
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
    expect(filterGraph(audioArgs(audioFiles(plan), undefined))?.match(/aeval=/g)).toHaveLength(1);
  }
});

const ffmpeg = process.env.LINETEST_TEST_AUDIO_FFMPEG;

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
    // 使用生产滤镜输出 PCM，避开 AAC 的损耗与编码延迟来检查逐样本包络。
    const pcm = execFileSync(ffmpeg, [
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
