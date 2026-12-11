import { execFileSync, spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { analysisEligibility } from '../asset-analysis-service.js';
import * as runner from '../media-analysis/ffmpeg-runner.js';
import { coreDomain } from '../ports.js';
import { sha256 } from '../scene-files.js';
import { SessionLog } from '../session-log.js';
import { archiveVoiceExtract, extractVideoVoice, prepareVoiceExtract } from '../voice-extract.js';
import { narrationPcm } from '../wav.js';
import { WorkEditor } from '../work-editor.js';
import { WorkMediaSession } from '../work-media-session.js';
import { WorkRepository } from '../work-repository.js';
import { testFfmpeg } from './asset-analysis-fixtures.js';

vi.mock('node:child_process', async (load) => {
  const actual = await load<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

function setup(withAudio = true) {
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
    ...(withAudio
      ? [
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=440:sample_rate=24000:duration=2',
          '-c:a',
          'pcm_s16le',
        ]
      : []),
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
  const session = new WorkMediaSession(
    editor,
    abort.signal,
    () => true,
    () => {},
    () => testFfmpeg,
  );
  const extract = () =>
    extractVideoVoice(
      { directory: repo.directory, mediaSession: session },
      repo.work,
      'v',
      abort.signal,
      testFfmpeg,
    );
  const close = () => {
    abort.abort();
    repo.close();
    rmSync(root, { force: true, recursive: true });
  };
  return { path, editor, repo, extract, abort, close };
}

it.skipIf(!testFfmpeg)(
  '只暂存确定性的 48 kHz 立体声 PCM，显式归档后跨次抽取复用原登记',
  async () => {
    const f = setup();
    try {
      const first = await f.extract();
      expect(narrationPcm(first.bytes)).toMatchObject({
        sampleRate: 48_000,
        channels: 2,
        bits: 16,
        frames: 96_000,
      });
      expect(first.durationTicks).toBe(120_000);
      const staged = prepareVoiceExtract(f.repo.work, first);
      const archive = join(f.repo.directory, staged.asset.location.path);
      expect(staged.bytes).toBe(first.bytes);
      expect(staged.asset).toMatchObject({
        licenseStatus: 'licensed',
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

it.skipIf(!testFfmpeg)('无音轨视频返回明确错误', async () => {
  const f = setup(false);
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
