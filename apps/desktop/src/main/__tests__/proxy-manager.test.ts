import { ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AssetRecordSchema } from '@linetest/contracts';
import { findVerifiedFfmpeg } from '../ffmpeg-bin.js';
import { ensureVideoProxy } from '../proxy-manager.js';

const probeEncoders = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (importOriginal) => {
  const { promisify } = await import('node:util');
  return {
    ...(await importOriginal<typeof import('node:child_process')>()),
    execFile: Object.assign(vi.fn(), { [promisify.custom]: probeEncoders }),
    spawn: vi.fn(),
  };
});
vi.mock('../ffmpeg-bin.js', () => ({ findVerifiedFfmpeg: vi.fn() }));

const checkFfmpeg = vi.mocked(findVerifiedFfmpeg);
const spawnFfmpeg = vi.mocked(spawn);
const roots: string[] = [];

function fixture() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-proxy-')));
  roots.push(root);
  const source = 'synthetic video source';
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'assets/input.mp4'), source);
  const record = AssetRecordSchema.parse({
    id: 'video',
    kind: 'video',
    licenseStatus: 'owned',
    sha256: createHash('sha256').update(source).digest('hex'),
    location: { kind: 'archived', path: 'assets/input.mp4' },
  });
  const cache = join(root, '.linetest/proxies');
  const stem = join(cache, record.sha256.slice(0, 16));
  return { root, record, cache, proxyPath: `${stem}.720p.mp4`, indexPath: `${stem}.index.json` };
}

function mockEncode(code = 0, hold = false, frameCount = 3) {
  let complete = () => {};
  spawnFfmpeg.mockImplementationOnce((_bin, args) => {
    const child = Object.assign(new ChildProcess(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    const temp = Array.isArray(args) ? args.at(-1) : undefined;
    if (!temp) throw new Error('缺少代理暂存路径');
    writeFileSync(temp, 'synthetic proxy');
    complete = () => {
      child.stdout.end(`frame=${frameCount}\nprogress=end\n`);
      child.stderr.end(
        [900, 2900, 6900]
          .map((tick, index) => `[Parsed_showinfo_2 @ 0x123] n: ${index} pts: ${tick} pts_time:0\n`)
          .join(''),
      );
      setImmediate(() => child.emit('close', code));
    };
    if (!hold) queueMicrotask(complete);
    return child;
  });
  return () => complete();
}

beforeEach(() => {
  vi.resetAllMocks();
  checkFfmpeg.mockResolvedValue({ command: '/verified/ffmpeg', env: {} });
  probeEncoders.mockResolvedValue({ stdout: ' V....D h264_videotoolbox    VideoToolbox H.264' });
});
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it('代理与真实时间戳索引原子发布，并发及后续请求复用一次编码', async () => {
  const { root, record, cache, proxyPath, indexPath } = fixture();
  const complete = mockEncode(0, true);
  const first = ensureVideoProxy(root, record, '/chosen/ffmpeg');
  await vi.waitFor(() => expect(spawnFfmpeg).toHaveBeenCalledOnce());
  const next = ensureVideoProxy(root, record, '/chosen/ffmpeg');
  try {
    expect(checkFfmpeg).toHaveBeenCalledWith('/chosen/ffmpeg', undefined);
    expect(readdirSync(cache)).toEqual([expect.stringMatching(/\.tmp\.mp4$/)]);
    expect(existsSync(proxyPath)).toBe(false);
    expect(existsSync(indexPath)).toBe(false);
    const args = spawnFfmpeg.mock.calls[0]?.[1];
    expect(args).toEqual(
      expect.arrayContaining(['-g', '15', '-keyint_min', '-bf', '-fps_mode', 'passthrough']),
    );
    expect(args).toContainEqual(expect.stringContaining('min(ih,720)'));
    expect(args).toContain('h264_videotoolbox');
  } finally {
    complete();
    await Promise.all([first, next]);
  }
  const index = {
    version: 1,
    sourceSha256: record.sha256,
    proxySizeBytes: 'synthetic proxy'.length,
    ticksPerSecond: 60_000,
    sourceFrameTicks: [900, 2900, 6900],
  };
  expect(await first).toEqual({ status: 'ready', proxyPath, indexPath, index, reused: false });
  expect(await next).toEqual({ status: 'ready', proxyPath, indexPath, index, reused: true });
  expect(await ensureVideoProxy(root, record)).toEqual(await next);
  expect(JSON.parse(readFileSync(indexPath, 'utf8'))).toEqual(index);
  expect(readdirSync(cache).sort()).toEqual([basename(proxyPath), basename(indexPath)].sort());
  expect(checkFfmpeg).toHaveBeenCalledOnce();
  expect(spawnFfmpeg).toHaveBeenCalledOnce();
});

it('已验证的 FFmpeg 缺少预览可用编码器时如实返回降级', async () => {
  const { root, record, cache } = fixture();
  probeEncoders.mockResolvedValue({ stdout: ' V.S... mpeg4    MPEG-4 part 2' });
  await expect(ensureVideoProxy(root, record)).resolves.toMatchObject({ status: 'unavailable' });
  expect(existsSync(cache)).toBe(false);
  expect(spawnFfmpeg).not.toHaveBeenCalled();
});

it('代理目录软链越界和归档素材路径穿越都在启动 FFmpeg 前拒绝', async () => {
  const { root, record } = fixture();
  const outside = fixture().root;
  symlinkSync(outside, join(root, '.linetest'), 'dir');
  await expect(ensureVideoProxy(root, record)).resolves.toMatchObject({
    status: 'failed',
    reason: expect.stringContaining('链接或越界'),
  });
  await expect(
    ensureVideoProxy(root, {
      ...record,
      location: { kind: 'archived', path: 'assets/../../outside.mp4' },
    }),
  ).resolves.toMatchObject({ status: 'failed' });
  expect(readdirSync(outside)).toEqual(['assets']);
  expect(checkFfmpeg).not.toHaveBeenCalled();
  expect(spawnFfmpeg).not.toHaveBeenCalled();
});

it.each([false, true])(
  '合规 FFmpeg 不可用时返回 unavailable，许可证拒绝为 %s',
  async (rejected) => {
    const { root, record, cache } = fixture();
    if (rejected) checkFfmpeg.mockRejectedValue(new Error('FFmpeg 许可证不合规'));
    else checkFfmpeg.mockResolvedValue(undefined);
    await expect(ensureVideoProxy(root, record)).resolves.toEqual({
      status: 'unavailable',
      reason: expect.stringContaining(rejected ? '许可证不合规' : '未找到合规'),
    });
    expect(existsSync(cache)).toBe(false);
    expect(spawnFfmpeg).not.toHaveBeenCalled();
  },
);

it.each([1, 0])('FFmpeg 退出码 %d 或帧数不符时清理半成品，允许重试', async (code) => {
  const { root, record, cache } = fixture();
  mockEncode(code, false, 2);
  await expect(ensureVideoProxy(root, record)).resolves.toMatchObject({ status: 'failed' });
  expect(readdirSync(cache)).toEqual([]);
  mockEncode();
  await expect(ensureVideoProxy(root, record)).resolves.toMatchObject({
    status: 'ready',
    reused: false,
  });
});
