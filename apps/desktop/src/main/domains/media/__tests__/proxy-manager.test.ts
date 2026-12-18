import { ChildProcess, spawn } from 'node:child_process';
import { fixtureLink } from '../../__tests__/fixture-link.js';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AssetRecordSchema } from '@linetest/contracts';
import { findVerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';
import {
  classifyProxyFsError,
  ensureVideoProxy,
  parseShowinfoDisplaySize,
  readReadyVideoProxy,
  verifyVideoProxyFileHash,
} from '../ingest/proxy-manager.js';

const probeEncoders = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (importOriginal) => {
  const { promisify } = await import('node:util');
  return {
    ...(await importOriginal<typeof import('node:child_process')>()),
    execFile: Object.assign(vi.fn(), { [promisify.custom]: probeEncoders }),
    spawn: vi.fn(),
  };
});
vi.mock('../../../infra/media/ffmpeg-bin.js', () => ({
  findVerifiedFfmpeg: vi.fn(),
  findVerifiedFfprobe: vi.fn(),
}));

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

function mockEncode(code = 0, hold = false, frameCount = 3, sizeText = 's:1920x1080') {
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
          .map(
            (tick, index) =>
              `[Parsed_showinfo_1 @ 0x123] n: ${index} pts: ${tick} pts_time:0 ${sizeText}\n`,
          )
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
  checkFfmpeg.mockResolvedValue({ command: '/verified/ffmpeg', env: {}, source: 'configured' });
  probeEncoders.mockResolvedValue({ stdout: ' V....D h264_videotoolbox    VideoToolbox H.264' });
});
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it('代理与真实时间戳索引原子发布，并发及后续请求复用一次编码', async () => {
  const { root, record, cache, proxyPath, indexPath } = fixture();
  const complete = mockEncode(0, true);
  const first = ensureVideoProxy(root, record, { ffmpegPath: '/chosen/ffmpeg' });
  await vi.waitFor(() => expect(spawnFfmpeg).toHaveBeenCalledOnce());
  const next = ensureVideoProxy(root, record, { ffmpegPath: '/chosen/ffmpeg' });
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
    expect(args).toContain('-xerror');
  } finally {
    complete();
    await Promise.all([first, next]);
  }
  const expectedProxySha256 = createHash('sha256').update('synthetic proxy').digest('hex');
  const index = {
    version: 2,
    sourceSha256: record.sha256,
    proxySha256: expectedProxySha256,
    proxySizeBytes: 'synthetic proxy'.length,
    sourceWidthPx: 1920,
    sourceHeightPx: 1080,
    ticksPerSecond: 60_000,
    sourceFrameTicks: [900, 2900, 6900],
  };
  expect(await first).toEqual({ status: 'ready', proxyPath, indexPath, index, reused: false });
  expect(await next).toEqual({ status: 'ready', proxyPath, indexPath, index, reused: true });
  expect(await ensureVideoProxy(root, record)).toEqual(await next);
  expect(readReadyVideoProxy(root, record)).toEqual({ proxyPath, indexPath, index });
  expect(JSON.parse(readFileSync(indexPath, 'utf8'))).toEqual(index);
  expect(readdirSync(cache).sort()).toEqual([basename(proxyPath), basename(indexPath)].sort());
  expect(checkFfmpeg).toHaveBeenCalledOnce();
  expect(spawnFfmpeg).toHaveBeenCalledOnce();
});

it('旧版 v1 代理索引被视为过期并重新生成 v2 索引（含原件宽高）', async () => {
  const { root, record, cache, proxyPath, indexPath } = fixture();
  mkdirSync(cache, { recursive: true });
  writeFileSync(proxyPath, 'old proxy bytes');
  writeFileSync(
    indexPath,
    JSON.stringify({
      version: 1,
      sourceSha256: record.sha256,
      proxySizeBytes: 'old proxy bytes'.length,
      ticksPerSecond: 60_000,
      sourceFrameTicks: [900, 2900, 6900],
    }),
  );
  expect(readReadyVideoProxy(root, record)).toBeUndefined();
  mockEncode(0, false, 3, 's:2560x1440');
  const rebuilt = await ensureVideoProxy(root, record);
  const expectedProxySha256 = createHash('sha256').update('synthetic proxy').digest('hex');
  expect(rebuilt).toEqual({
    status: 'ready',
    proxyPath,
    indexPath,
    reused: false,
    index: {
      version: 2,
      sourceSha256: record.sha256,
      proxySha256: expectedProxySha256,
      proxySizeBytes: 'synthetic proxy'.length,
      sourceWidthPx: 2560,
      sourceHeightPx: 1440,
      ticksPerSecond: 60_000,
      sourceFrameTicks: [900, 2900, 6900],
    },
  });
  expect(spawnFfmpeg).toHaveBeenCalledOnce();
  expect(readReadyVideoProxy(root, record)?.index.sourceWidthPx).toBe(2560);
});

it('FFmpeg 未输出原件分辨率时失败并清理临时文件', async () => {
  const { root, record, cache } = fixture();
  mockEncode(0, false, 3, '');
  await expect(ensureVideoProxy(root, record)).resolves.toEqual({
    status: 'failed',
    reason: expect.stringContaining('原件视频分辨率'),
  });
  expect(readdirSync(cache)).toEqual([]);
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
  fixtureLink(outside, join(root, '.linetest'), 'dir');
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

it('showinfo 解析 sar 计算显示宽度，sar 缺失或 0:1/1:1 按 1 处理', async () => {
  expect(
    parseShowinfoDisplaySize(
      '[Parsed_showinfo_1 @ 0x1] n: 0 pts: 0 pts_time:0 s:720x480 i:P sar:32/27',
    ),
  ).toEqual({ sourceWidthPx: 853, sourceHeightPx: 480 });
  expect(
    parseShowinfoDisplaySize(
      '[Parsed_showinfo_1 @ 0x1] n: 0 pts: 0 pts_time:0 s:1440x1080 sar:4:3',
    ),
  ).toEqual({ sourceWidthPx: 1920, sourceHeightPx: 1080 });
  expect(parseShowinfoDisplaySize('s:1920x1080 sar:1/1')).toEqual({
    sourceWidthPx: 1920,
    sourceHeightPx: 1080,
  });
  expect(parseShowinfoDisplaySize('s:1920x1080 sar:0:1')).toEqual({
    sourceWidthPx: 1920,
    sourceHeightPx: 1080,
  });
  expect(parseShowinfoDisplaySize('s:1920x1080')).toEqual({
    sourceWidthPx: 1920,
    sourceHeightPx: 1080,
  });

  const { root, record } = fixture();
  mockEncode(0, false, 3, 's:720x480 sar:32/27');
  const verified = vi.fn();
  const result = await ensureVideoProxy(root, record, { onSourceVerified: verified });
  expect(result).toMatchObject({
    status: 'ready',
    reused: false,
    index: {
      version: 2,
      sourceWidthPx: 853,
      sourceHeightPx: 480,
    },
  });
  expect(verified).toHaveBeenCalledOnce();
  expect(verified.mock.calls[0]?.[0]).toMatchObject({
    size: BigInt('synthetic video source'.length),
  });
});

it('传入 verifySourceIdentity 命中已核验缓存时跳过自身哈希，返回 mismatch 时拒绝编码', async () => {
  const { root, record } = fixture();
  mockEncode();
  const verifySource = vi.fn(async () => 'verified' as const);
  const onVerified = vi.fn();
  const ready = await ensureVideoProxy(root, record, {
    onSourceVerified: onVerified,
    verifySourceIdentity: verifySource,
  });
  expect(ready).toMatchObject({ status: 'ready', reused: false });
  expect(verifySource).toHaveBeenCalledOnce();
  expect(onVerified).toHaveBeenCalledOnce();
  expect(spawnFfmpeg).toHaveBeenCalledOnce();

  const second = fixture();
  const mismatch = vi.fn(async () => 'mismatch' as const);
  const rejected = await ensureVideoProxy(second.root, second.record, {
    verifySourceIdentity: mismatch,
  });
  expect(rejected).toEqual({ status: 'failed', reason: '视频素材内容与登记指纹不符' });
  expect(mismatch).toHaveBeenCalledOnce();
  expect(spawnFfmpeg).toHaveBeenCalledOnce();
});

it('旧版 v2 索引缺少 proxySha256 时视为需升级并重新生成写入内容指纹', async () => {
  const { root, record, cache, proxyPath, indexPath } = fixture();
  mkdirSync(cache, { recursive: true });
  writeFileSync(proxyPath, 'legacy proxy bytes');
  writeFileSync(
    indexPath,
    JSON.stringify({
      version: 2,
      sourceSha256: record.sha256,
      proxySizeBytes: 'legacy proxy bytes'.length,
      sourceWidthPx: 1920,
      sourceHeightPx: 1080,
      ticksPerSecond: 60_000,
      sourceFrameTicks: [900, 2900, 6900],
    }),
  );
  // 缺 proxySha256 的旧索引不可直接复用
  expect(readReadyVideoProxy(root, record)).toBeUndefined();
  mockEncode();
  const upgraded = await ensureVideoProxy(root, record);
  const expectedProxySha256 = createHash('sha256').update('synthetic proxy').digest('hex');
  expect(upgraded).toMatchObject({
    status: 'ready',
    reused: false,
    index: {
      version: 2,
      sourceSha256: record.sha256,
      proxySha256: expectedProxySha256,
      proxySizeBytes: 'synthetic proxy'.length,
    },
  });
  expect(spawnFfmpeg).toHaveBeenCalledOnce();
  expect(readReadyVideoProxy(root, record)?.index.proxySha256).toBe(expectedProxySha256);
});

it('verifyVideoProxyFileHash 识别同大小原地改写为 corrupt，并把 EACCES/EMFILE/EIO 归类为 transient 且不删文件', async () => {
  const { root, record, proxyPath, indexPath } = fixture();
  mockEncode();
  const created = await ensureVideoProxy(root, record);
  if (created.status !== 'ready' || !created.index.proxySha256) throw new Error('代理未就绪');

  // 1. 完好文件通过校验
  const ok = await verifyVideoProxyFileHash(
    proxyPath,
    created.index.proxySha256,
    created.index.proxySizeBytes,
  );
  expect(ok.status).toBe('ok');

  // 2. 模拟 EMFILE / EIO：归类为 transient，返回可读原因，绝不删除磁盘文件
  const emfileRes = await verifyVideoProxyFileHash(
    proxyPath,
    created.index.proxySha256,
    created.index.proxySizeBytes,
    {
      hashHandle: async () => {
        throw Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' });
      },
    },
  );
  expect(emfileRes).toMatchObject({
    status: 'transient',
    code: 'EMFILE',
    reason: expect.stringContaining('打开文件数'),
  });
  expect(existsSync(proxyPath)).toBe(true);
  expect(existsSync(indexPath)).toBe(true);

  const eioRes = await verifyVideoProxyFileHash(
    proxyPath,
    created.index.proxySha256,
    created.index.proxySizeBytes,
    {
      hashHandle: async () => {
        throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
      },
    },
  );
  expect(eioRes).toMatchObject({ status: 'transient', code: 'EIO' });
  expect(existsSync(proxyPath)).toBe(true);

  // 3. EACCES：真实 chmod 0o000（非 root 时）或 classifyProxyFsError 均归类为 transient 且保留文件
  expect(
    classifyProxyFsError(Object.assign(new Error('EACCES'), { code: 'EACCES' })),
  ).toMatchObject({ kind: 'transient', code: 'EACCES' });
  expect(
    classifyProxyFsError(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })),
  ).toMatchObject({ kind: 'corrupt' });
  if (process.getuid && process.getuid() !== 0) {
    chmodSync(proxyPath, 0o000);
    try {
      const eaccesRes = await verifyVideoProxyFileHash(
        proxyPath,
        created.index.proxySha256,
        created.index.proxySizeBytes,
      );
      expect(eaccesRes).toMatchObject({
        status: 'transient',
        code: 'EACCES',
        reason: expect.stringContaining('权限'),
      });
      expect(existsSync(proxyPath)).toBe(true);
    } finally {
      chmodSync(proxyPath, 0o600);
    }
  }

  // 4. 同大小原地覆写头部字节：大小不变，哈希不匹配 -> corrupt
  const fd = openSync(proxyPath, 'r+');
  try {
    writeSync(fd, Buffer.from('CORRUPT'), 0, 7, 0);
  } finally {
    closeSync(fd);
  }
  const corrupted = await verifyVideoProxyFileHash(
    proxyPath,
    created.index.proxySha256,
    created.index.proxySizeBytes,
  );
  expect(corrupted).toMatchObject({ status: 'corrupt', reason: '视频代理内容指纹不符' });
});

it('verifyVideoProxyFileHash 与 classifyProxyFsError 将校验/读取期间的身份变化归类为 changed 而非 corrupt', async () => {
  const { root, record, proxyPath } = fixture();
  mockEncode();
  const created = await ensureVideoProxy(root, record);
  if (created.status !== 'ready' || !created.index.proxySha256) throw new Error('代理未就绪');
  const expectedProxySha256 = created.index.proxySha256;

  // 1. 哈希计算期间文件被 touch（mtime/ctime 变化）-> 返回 changed 而非 corrupt，且不删文件
  const changedRes = await verifyVideoProxyFileHash(
    proxyPath,
    expectedProxySha256,
    created.index.proxySizeBytes,
    {
      hashHandle: async () => {
        const touched = new Date(Date.now() + 12_000);
        utimesSync(proxyPath, touched, touched);
        return expectedProxySha256;
      },
    },
  );
  expect(changedRes).toMatchObject({
    status: 'changed',
    reason: expect.stringContaining('变化'),
  });
  expect(existsSync(proxyPath)).toBe(true);

  // 2. openProxyFileForRead 抛出的“读取期间代理文件身份已变化”归类为 changed
  expect(classifyProxyFsError(new Error('读取期间代理文件身份已变化'))).toEqual({
    kind: 'changed',
    reason: '读取期间代理文件身份已变化',
  });
});

it('readReadyVideoProxy 支持区分缺 proxySha256 的旧版 v2 索引与缺失/损坏索引', () => {
  const { root, record, cache, proxyPath, indexPath } = fixture();
  mkdirSync(cache, { recursive: true });
  writeFileSync(proxyPath, 'legacy proxy bytes');
  writeFileSync(
    indexPath,
    JSON.stringify({
      version: 2,
      sourceSha256: record.sha256,
      proxySizeBytes: 'legacy proxy bytes'.length,
      sourceWidthPx: 1920,
      sourceHeightPx: 1080,
      ticksPerSecond: 60_000,
      sourceFrameTicks: [900, 2900, 6900],
    }),
  );

  // 默认仍返回 undefined（不可直接复用）
  expect(readReadyVideoProxy(root, record)).toBeUndefined();
  // 允许旧索引时返回索引且 proxySha256 为 undefined，以便上层识别为需升级
  const legacy = readReadyVideoProxy(root, record, { allowLegacyWithoutHash: true });
  expect(legacy).toBeDefined();
  expect(legacy?.index.proxySha256).toBeUndefined();
  expect(legacy?.index.sourceSha256).toBe(record.sha256);

  // 索引损坏或缺失时，即使传 allowLegacyWithoutHash 也返回 undefined
  writeFileSync(indexPath, '{bad json');
  expect(readReadyVideoProxy(root, record, { allowLegacyWithoutHash: true })).toBeUndefined();
});

it('即使编码器成功返回、帧数与索引一致，覆盖时长不足也不能发布或复用', async () => {
  const { root, record, cache } = fixture();
  mockEncode();
  const longer = { ...record, durationTicks: 120000 };
  expect(await ensureVideoProxy(root, longer)).toMatchObject({
    status: 'failed',
    reason: expect.stringContaining('时长'),
  });
  expect(readdirSync(cache)).toEqual([]);
  mockEncode();
  expect((await ensureVideoProxy(root, record)).status).toBe('ready');
  expect(readReadyVideoProxy(root, longer)).toBeUndefined();
  mockEncode();
  expect((await ensureVideoProxy(root, longer)).status).toBe('failed');
});
