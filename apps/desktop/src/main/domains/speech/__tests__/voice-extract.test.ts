import { execFileSync, spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { analysisEligibility } from '../../media/analysis/asset-analysis-service.js';
import * as runner from '../../media/engine/ffmpeg-runner.js';
import { audioArgs } from '../../export/media-exporter.js';
import { prepareRecognitionWav } from '../../../infra/media/speech-recognition-wav.js';
import { coreDomain } from '../../../infra/ports.js';
import { sha256 } from '../../../infra/media/scene-files.js';
import { SessionLog } from '../../work/storage/session-log.js';
import {
  archiveVoiceExtract,
  extractVideoVoice,
  prepareVoiceExtract,
} from '../recognition/voice-extract.js';
import { narrationPcm } from '../../../infra/media/wav.js';
import { WorkEditor } from '../../work/editor/work-editor.js';
import { WorkMediaSession } from '../../media/ingest/work-media-session.js';
import { WorkRepository } from '../../work/storage/work-repository.js';
import { testFfmpeg } from '../../../__tests__/fixtures/asset-analysis-fixtures.js';

vi.mock('node:child_process', async (load) => {
  const actual = await load<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

function monoInput(sampleRate: number) {
  return ['-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=${sampleRate}:duration=2`];
}

function setup(audioInputs: string[] = monoInput(24_000)) {
  if (!testFfmpeg) throw Error('缺少随包 FFmpeg');
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-voice-test-')));
  const path = join(root, 'video.mov');
  execFileSync(testFfmpeg, [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=s=64x64:r=10:d=2',
    ...audioInputs,
    '-c:a',
    'pcm_s16le',
    '-c:v',
    'mpeg4',
    path,
  ]);
  const work = coreDomain.create('抽取口播', '16:9');
  work.assets.push({
    id: 'v',
    kind: 'video',
    licenseStatus: 'licensed',
    sha256: sha256(readFileSync(path)),
    location: { kind: 'external', path },
  });
  const repo = WorkRepository.create(join(root, 'work'), work);
  const editor = new WorkEditor(repo, new SessionLog(repo.index, () => {}), coreDomain, () => {});
  const abort = new AbortController();
  const session = new WorkMediaSession({
    editor,
    signal: abort.signal,
    isActive: () => true,
    broadcast: () => {},
    ffmpegPath: () => testFfmpeg,
  });
  const extract = (enhance?: boolean) =>
    extractVideoVoice({
      enhance,
      host: { directory: repo.directory, mediaSession: session },
      work: repo.work,
      videoId: 'v',
      signal: abort.signal,
      preferredFfmpeg: testFfmpeg,
    });
  const close = () => {
    abort.abort();
    repo.close();
    rmSync(root, { force: true, recursive: true });
  };
  return { path, editor, repo, extract, abort, close };
}

it.skipIf(!testFfmpeg)(
  '只暂存确定性的 48 kHz 单声道 PCM，显式归档后跨次抽取复用原登记',
  async () => {
    const f = setup();
    try {
      const first = await f.extract();
      expect(narrationPcm(first.bytes)).toMatchObject({
        sampleRate: 48_000,
        channels: 1,
        bits: 16,
        frames: 96_000,
      });
      expect(first.durationTicks).toBe(120_000);
      const staged = prepareVoiceExtract(f.repo.work, first);
      const archive = join(f.repo.directory, staged.asset.location.path);
      expect(staged.bytes).toBe(first.bytes);
      expect(staged.asset).toMatchObject({
        licenseStatus: 'owned',
        sha256: sha256(first.bytes),
        location: {
          kind: 'archived',
          path: 'assets/voice-extract-' + first.sha256.slice(0, 12) + '.wav',
        },
      });
      expect(existsSync(archive)).toBe(false);
      expect(f.repo.work.assets).toHaveLength(1);
      vi.spyOn(f.repo, 'save').mockImplementationOnce(() => {
        throw new Error('清单写入失败');
      });
      expect(() => archiveVoiceExtract(f.editor, first)).toThrow('清单写入失败');
      expect(existsSync(archive)).toBe(false);
      expect(f.repo.work.assets).toHaveLength(1);
      const asset = archiveVoiceExtract(f.editor, first);
      expect(readFileSync(archive).equals(first.bytes)).toBe(true);
      expect(analysisEligibility(asset)).toBe('skip');
      const second = await f.extract();
      expect(second.sha256).toBe(first.sha256);
      const mtime = statSync(archive, { bigint: true }).mtimeNs;
      expect(prepareVoiceExtract(f.repo.work, second)).toEqual({ asset });
      expect(archiveVoiceExtract(f.editor, second)).toEqual(asset);
      expect(f.repo.work.assets).toHaveLength(2);
      expect(statSync(archive, { bigint: true }).mtimeNs).toBe(mtime);
      expect(f.editor.undoCount).toBe(1);
      for (const conflict of [
        { ...asset, kind: 'video' as const },
        { ...asset, location: { kind: 'external' as const, path: archive } },
      ])
        expect(() => prepareVoiceExtract({ assets: [conflict] }, second)).toThrow('指纹已被');
      f.editor.history('undo');
      writeFileSync(archive, '其他内容');
      expect(() => archiveVoiceExtract(f.editor, second)).toThrow('其他内容占用');
      expect(readFileSync(archive, 'utf8')).toBe('其他内容');
      expect(f.repo.work.assets).toHaveLength(1);
    } finally {
      f.close();
    }
  },
);

it.skipIf(!testFfmpeg)('美化保留 PCM16 采样数与原片时钟，原声和美化版各自按指纹归档', async () => {
  const f = setup();
  try {
    const raw = await f.extract(false);
    const enhanced = await f.extract(true);
    expect((await f.extract()).sha256).toBe(raw.sha256);
    expect(narrationPcm(enhanced.bytes)).toMatchObject({
      sampleRate: 48_000,
      channels: 1,
      bits: 16,
      frames: 96_000,
    });
    expect(enhanced.durationTicks).toBe(raw.durationTicks);
    expect(enhanced.sha256).toBe(sha256(enhanced.bytes));
    expect(enhanced.sha256).not.toBe(raw.sha256);
    expect((await f.extract(true)).sha256).toBe(enhanced.sha256);
    const original = archiveVoiceExtract(f.editor, raw);
    const processed = archiveVoiceExtract(f.editor, enhanced);
    expect(processed.location.path).not.toBe(original.location.path);
    expect(f.repo.work.assets).toHaveLength(3);
  } finally {
    f.close();
  }
});

it.skipIf(!testFfmpeg)('美化不推迟原片脉冲，靠近片尾的声音也不能被降噪窗口截掉', async () => {
  const f = setup(['-f', 'lavfi', '-i', "aevalsrc='0.4*eq(n,4800)-0.3*eq(n,95988)':s=48000:d=2"]);
  try {
    for (const enhance of [false, true]) {
      const pcm = narrationPcm((await f.extract(enhance)).bytes);
      expect(pcm.frames).toBe(96_000);
      expect(pcm.samples.readInt16LE(4800 * pcm.blockAlign)).toBeGreaterThan(1000);
      expect(pcm.samples.readInt16LE(95988 * pcm.blockAlign)).toBeLessThan(-1000);
    }
  } finally {
    f.close();
  }
});

it.skipIf(!testFfmpeg)('无音轨视频返回明确错误', async () => {
  const f = setup([]);
  try {
    await expect(f.extract()).rejects.toThrow('该视频素材没有音轨');
  } finally {
    f.close();
  }
});

it.skipIf(!testFfmpeg).each(['替换原片', '取消抽取'])(
  '%s 时拒绝交付并回收临时目录和解码进程',
  async (action) => {
    const f = setup();
    const run = runner.runFfmpegProcess;
    let temp: string | undefined;
    let pid: number | undefined;
    const spy = vi.spyOn(runner, 'runFfmpegProcess').mockImplementation((binary, args, options) => {
      const output = args.at(-1);
      if (!output?.endsWith('voice.wav')) return run(binary, args, options);
      temp = dirname(output);
      // 降低真实解码速度，在 FFmpeg 已打开原件、仍持有进程时执行替换或取消。
      const reading = args.indexOf('-i');
      const pending = run(
        binary,
        [...args.slice(0, reading), '-readrate', '4', ...args.slice(reading)],
        options,
      );
      const child = vi.mocked(spawn).mock.results.at(-1)?.value;
      pid = child?.pid;
      child?.stderr?.once('data', () => {
        if (action === '取消抽取') f.abort.abort();
        else {
          copyFileSync(f.path, f.path + '.new');
          renameSync(f.path + '.new', f.path);
        }
      });
      return pending;
    });
    try {
      if (action === '取消抽取')
        await expect(f.extract()).rejects.toMatchObject({ name: 'AbortError' });
      else await expect(f.extract()).rejects.toThrow('变化');
      const childPid = pid;
      if (!childPid || !temp) throw Error('未启动抽取进程');
      expect(() => process.kill(childPid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
      if (action === '取消抽取')
        expect(vi.mocked(spawn).mock.results.at(-1)?.value.signalCode).toBe('SIGKILL');
      expect(existsSync(temp)).toBe(false);
      expect(f.repo.work.assets).toHaveLength(1);
    } finally {
      spy.mockRestore();
      f.close();
    }
  },
);

it.skipIf(!testFfmpeg)('识别与抽取均选择晚入一秒的第一音轨，保留容器前导静音', async () => {
  const f = setup([
    '-itsoffset',
    '1',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=1',
    ...monoInput(48_000),
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-map',
    '2:a:0',
    '-disposition:a:0',
    '0',
    '-disposition:a:1',
    'default',
  ]);
  try {
    const wav = join(dirname(f.path), 'recognition.wav');
    await prepareRecognitionWav(
      { kind: 'file', filePath: f.path },
      wav,
      f.abort.signal,
      testFfmpeg,
    );
    for (const [bytes, sampleRate] of [
      [readFileSync(wav), 16_000],
      [(await f.extract()).bytes, 48_000],
    ] as const) {
      const pcm = narrationPcm(bytes);
      expect(pcm.sampleRate).toBe(sampleRate);
      expect(pcm.frames).toBe(2 * sampleRate);
      let frame = 0;
      while (frame < pcm.frames && !pcm.samples.readInt16LE(frame * pcm.blockAlign)) frame++;
      // 48 → 16 kHz 重采样的滤波器可在信号边沿产生亚毫秒预振铃。
      expect(Math.abs(frame / sampleRate - 1)).toBeLessThan(0.001);
    }
  } finally {
    f.close();
  }
});

it.skipIf(!testFfmpeg)('48 kHz 单声道原声抽取和 FFmpeg 导出的左右声道都保持原幅', async () => {
  if (!testFfmpeg) return;
  const f = setup(monoInput(48_000));
  try {
    const raw = execFileSync(testFfmpeg, [
      '-v',
      'error',
      '-i',
      f.path,
      '-map',
      '0:a:0',
      '-f',
      's16le',
      '-',
    ]);
    const voice = await f.extract();
    const pcm = narrationPcm(voice.bytes);
    expect(pcm.channels).toBe(1);
    expect(pcm.samples.equals(raw)).toBe(true);
    const path = join(dirname(f.path), 'voice.wav');
    writeFileSync(path, voice.bytes);
    const args = audioArgs(
      [
        {
          path,
          clip: {
            startSeconds: 0,
            durationSeconds: 2,
            sourceStartSeconds: 0,
            sourceDurationSeconds: 2,
            gains: [],
            voice: true,
          },
        },
      ],
      undefined,
    );
    const stereo = execFileSync(testFfmpeg, [
      '-v',
      'error',
      '-i',
      f.path,
      ...args.slice(0, args.indexOf('-map')),
      '-map',
      '[mix]',
      '-f',
      's16le',
      '-',
    ]);
    const expected = Buffer.alloc(raw.length * 2);
    for (let at = 0; at < raw.length; at += 2) {
      const sample = raw.readInt16LE(at);
      expected.writeInt16LE(sample, at * 2);
      expected.writeInt16LE(sample, at * 2 + 2);
    }
    expect(stereo.equals(expected)).toBe(true);
  } finally {
    f.close();
  }
});

it.skipIf(!testFfmpeg).each([
  ['stereo', '0.25|-0.125', 8192, -4096],
  ['quad', '0.25|-0.125|0.125|0.25', 6144, 2048],
] as const)('抽取 %s 沿用混音扬声器布局', async (layout, samples, left, right) => {
  const f = setup(['-f', 'lavfi', '-i', `aevalsrc=${samples}:c=${layout}:s=48000:d=0.1`]);
  try {
    const pcm = narrationPcm((await f.extract()).bytes);
    expect(pcm.channels).toBe(2);
    expect([pcm.samples.readInt16LE(0), pcm.samples.readInt16LE(2)]).toEqual([left, right]);
    expect(narrationPcm((await f.extract(true)).bytes)).toMatchObject({
      channels: 2,
      frames: pcm.frames,
      sampleRate: 48_000,
      bits: 16,
    });
  } finally {
    f.close();
  }
});

it.skipIf(!testFfmpeg)(
  '复用已登记的归档时恢复丢失文件，提交失败回滚，拒绝篡改及硬链接',
  async () => {
    const f = setup();
    try {
      const voice = await f.extract();
      const asset = archiveVoiceExtract(f.editor, voice);
      const path = join(f.repo.directory, asset.location.path);
      rmSync(path);
      vi.spyOn(f.repo, 'save').mockImplementationOnce(() => {
        throw new Error('清单写入失败');
      });
      const place = () => [{ type: 'set_aspect_ratio' as const, aspectRatio: '9:16' as const }];
      expect(() => archiveVoiceExtract(f.editor, voice, place)).toThrow('清单写入失败');
      expect(existsSync(path)).toBe(false);
      expect(archiveVoiceExtract(f.editor, voice, place)).toEqual(asset);
      expect(readFileSync(path).equals(voice.bytes)).toBe(true);
      expect(f.repo.work.assets).toHaveLength(2);
      linkSync(path, path + '.link');
      expect(() => archiveVoiceExtract(f.editor, voice)).toThrow('其他内容占用');
      rmSync(path + '.link');
      const changed = Buffer.from(voice.bytes);
      changed.writeInt16LE(42, changed.length - 2);
      writeFileSync(path, changed);
      expect(() => archiveVoiceExtract(f.editor, voice)).toThrow('其他内容占用');
      expect(readFileSync(path).equals(changed)).toBe(true);
    } finally {
      f.close();
    }
  },
);

it.skipIf(!testFfmpeg)('读入内存前拒绝超过 512 MiB 的原声并清理临时目录', async () => {
  const f = setup();
  let wav: string | undefined;
  const run = runner.runFfmpegProcess;
  const spy = vi.spyOn(runner, 'runFfmpegProcess').mockImplementation(async (...args) => {
    const result = await run(...args);
    const output = args[1].at(-1);
    if (output?.endsWith('voice.wav')) {
      wav = output;
      truncateSync(wav, 512 * 1024 * 1024 + 1);
    }
    return result;
  });
  try {
    await expect(f.extract()).rejects.toThrow('原声超过 512 MiB');
    if (!wav) throw new Error('没有生成临时 WAV');
    expect(existsSync(dirname(wav))).toBe(false);
  } finally {
    spy.mockRestore();
    f.close();
  }
});
