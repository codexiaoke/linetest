import { nodeExecutable } from '../../__tests__/fixtures/node-executable.js';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { shellPath } from 'shell-path';
import {
  bundledFfmpegLookup,
  findVerifiedFfmpeg,
  findVerifiedFfprobe,
  type VerifiedFfmpeg,
} from '../media/ffmpeg-bin.js';

vi.mock('shell-path', () => ({
  shellPath: vi.fn(async () => ''),
}));

const mockedShellPath = vi.mocked(shellPath);
const roots: string[] = [];

function createTempDir(prefix = 'lt-ffmpeg-bin-'): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  roots.push(dir);
  return dir;
}

function writeFakeBinary(
  dir: string,
  name: 'ffmpeg' | 'ffprobe',
  bannerLines: readonly string[],
): string {
  mkdirSync(dir, { recursive: true });
  const file = nodeExecutable(dir, name);
  const body = JSON.stringify(bannerLines.join('\n'));
  writeFileSync(file, `#!${process.execPath}\nconsole.log(${body});\n`, { mode: 0o755 });
  return file;
}

const VALID_FFMPEG_BANNER = [
  'ffmpeg version 9.1 Copyright (c) 2000-2026 the FFmpeg developers',
  'configuration: --disable-gpl --disable-nonfree --enable-videotoolbox',
];
const VALID_FFPROBE_BANNER = [
  'ffprobe version 9.1 Copyright (c) 2000-2026 the FFmpeg developers',
  'configuration: --disable-gpl --disable-nonfree --enable-videotoolbox',
];
const GPL_FFMPEG_BANNER = [
  'ffmpeg version 9.1 Copyright (c) 2000-2026 the FFmpeg developers',
  'configuration: --enable-gpl --enable-libx264',
];
const GPL_FFPROBE_BANNER = [
  'ffprobe version 9.1 Copyright (c) 2000-2026 the FFmpeg developers',
  'configuration: --enable-gpl',
];

beforeEach(() => {
  mockedShellPath.mockReset();
  mockedShellPath.mockResolvedValue('');
  vi.stubEnv('LINETEST_FFMPEG_PATH', '');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('findVerifiedFfmpeg 按「设置路径 → 环境变量 → 随包附带 → PATH」顺序查找并标注 source', async () => {
  const root = createTempDir();
  const configuredDir = join(root, 'configured');
  const envDir = join(root, 'env');
  const bundledDir = join(root, 'bundled');
  const pathDir = join(root, 'path');

  const configuredBin = writeFakeBinary(configuredDir, 'ffmpeg', VALID_FFMPEG_BANNER);
  const envBin = writeFakeBinary(envDir, 'ffmpeg', VALID_FFMPEG_BANNER);
  const bundledBin = writeFakeBinary(bundledDir, 'ffmpeg', VALID_FFMPEG_BANNER);
  writeFakeBinary(pathDir, 'ffmpeg', VALID_FFMPEG_BANNER);

  vi.stubEnv('LINETEST_FFMPEG_PATH', envBin);
  vi.stubEnv('PATH', pathDir);
  const resolveSpy = vi.spyOn(bundledFfmpegLookup, 'resolveDirs').mockReturnValue([bundledDir]);

  // 1. 设置路径优先
  const first = await findVerifiedFfmpeg(configuredBin);
  expect(first).toMatchObject({ command: configuredBin, source: 'configured' });

  // 2. 环境变量次之
  const second = await findVerifiedFfmpeg();
  expect(second).toMatchObject({ command: envBin, source: 'env' });

  // 3. 随包附带第三
  vi.stubEnv('LINETEST_FFMPEG_PATH', '');
  const third = await findVerifiedFfmpeg();
  expect(third).toMatchObject({ command: bundledBin, source: 'bundled' });

  // 4. 随包附带缺失时回退到 PATH
  resolveSpy.mockReturnValue([join(root, 'missing-bundled')]);
  const fourth = await findVerifiedFfmpeg();
  expect(fourth).toMatchObject({ command: 'ffmpeg', source: 'path' });
});

it('findVerifiedFfmpeg 在当前 PATH 缺失时回退到登录 shell PATH', async () => {
  const root = createTempDir();
  const emptyPathDir = join(root, 'empty-path');
  const loginPathDir = join(root, 'login-path');
  mkdirSync(emptyPathDir, { recursive: true });
  writeFakeBinary(loginPathDir, 'ffmpeg', VALID_FFMPEG_BANNER);

  vi.stubEnv('PATH', emptyPathDir);
  vi.spyOn(bundledFfmpegLookup, 'resolveDirs').mockReturnValue([]);
  mockedShellPath.mockResolvedValue(loginPathDir);

  const found = await findVerifiedFfmpeg();
  expect(found).toMatchObject({ command: 'ffmpeg', source: 'path' });
  expect(found?.env.PATH).toContain(loginPathDir);
});

it('随包附带的 ffmpeg 横幅含 --enable-gpl 时直接抛错，不能静默回退到 PATH', async () => {
  const root = createTempDir();
  const bundledDir = join(root, 'bundled');
  const pathDir = join(root, 'path');

  writeFakeBinary(bundledDir, 'ffmpeg', GPL_FFMPEG_BANNER);
  writeFakeBinary(pathDir, 'ffmpeg', VALID_FFMPEG_BANNER);

  vi.stubEnv('PATH', pathDir);
  vi.spyOn(bundledFfmpegLookup, 'resolveDirs').mockReturnValue([bundledDir]);

  await expect(findVerifiedFfmpeg()).rejects.toThrow('FFmpeg 许可证不合规');
});

it('打包态模拟 process.resourcesPath 时命中 Resources/ffmpeg 并返回 bundled', async () => {
  const root = createTempDir();
  const resourcesDir = join(root, 'Contents', 'Resources');
  const bundledBin = writeFakeBinary(join(resourcesDir, 'ffmpeg'), 'ffmpeg', VALID_FFMPEG_BANNER);

  const descriptor = Object.getOwnPropertyDescriptor(process, 'resourcesPath');
  Object.defineProperty(process, 'resourcesPath', {
    value: resourcesDir,
    configurable: true,
    writable: true,
  });
  try {
    const found = await findVerifiedFfmpeg();
    expect(found).toMatchObject({ command: bundledBin, source: 'bundled' });
  } finally {
    if (descriptor) Object.defineProperty(process, 'resourcesPath', descriptor);
    else Reflect.deleteProperty(process, 'resourcesPath');
  }
});

it('显式设置的缺失路径返回 undefined，不静默回退到随包附带或 PATH', async () => {
  const root = createTempDir();
  const bundledDir = join(root, 'bundled');
  writeFakeBinary(bundledDir, 'ffmpeg', VALID_FFMPEG_BANNER);
  vi.spyOn(bundledFfmpegLookup, 'resolveDirs').mockReturnValue([bundledDir]);

  const found = await findVerifiedFfmpeg(join(root, 'nonexistent-ffmpeg'));
  expect(found).toBeUndefined();
});

it('findVerifiedFfprobe 遵循「ffmpeg 同目录 → 随包附带 → PATH」，缺失时返回 undefined', async () => {
  const root = createTempDir();
  const customDir = join(root, 'custom');
  const bundledDir = join(root, 'bundled');
  const pathDir = join(root, 'path');

  const customFfmpeg = writeFakeBinary(customDir, 'ffmpeg', VALID_FFMPEG_BANNER);
  const customFfprobe = writeFakeBinary(customDir, 'ffprobe', VALID_FFPROBE_BANNER);
  const bundledFfprobe = writeFakeBinary(bundledDir, 'ffprobe', VALID_FFPROBE_BANNER);
  writeFakeBinary(pathDir, 'ffprobe', VALID_FFPROBE_BANNER);

  vi.stubEnv('PATH', pathDir);
  const resolveSpy = vi.spyOn(bundledFfmpegLookup, 'resolveDirs').mockReturnValue([bundledDir]);

  // 1. 已解析出的 ffmpeg 同目录优先（对象传参与路径传参均生效）
  const verified: VerifiedFfmpeg = {
    command: customFfmpeg,
    env: process.env,
    source: 'configured',
  };
  expect(await findVerifiedFfprobe(verified)).toMatchObject({
    command: customFfprobe,
    source: 'configured',
  });
  expect(await findVerifiedFfprobe(customFfmpeg)).toMatchObject({
    command: customFfprobe,
    source: 'configured',
  });

  // 2. 同目录无 ffprobe 时回退到随包附带
  const ffmpegOnlyDir = join(root, 'ffmpeg-only');
  const ffmpegOnly = writeFakeBinary(ffmpegOnlyDir, 'ffmpeg', VALID_FFMPEG_BANNER);
  expect(await findVerifiedFfprobe(ffmpegOnly)).toMatchObject({
    command: bundledFfprobe,
    source: 'bundled',
  });

  // 3. 随包附带也缺失时回退到 PATH
  resolveSpy.mockReturnValue([join(root, 'missing-bundled')]);
  expect(await findVerifiedFfprobe()).toMatchObject({
    command: 'ffprobe',
    source: 'path',
  });

  // 4. 全部缺失时返回 undefined，供调用方降级
  const emptyDir = join(root, 'empty');
  mkdirSync(emptyDir, { recursive: true });
  vi.stubEnv('PATH', emptyDir);
  expect(await findVerifiedFfprobe()).toBeUndefined();
});

it('随包附带的 ffprobe 横幅含 --enable-gpl 时抛错，不静默回退到 PATH', async () => {
  const root = createTempDir();
  const bundledDir = join(root, 'bundled');
  const pathDir = join(root, 'path');

  writeFakeBinary(bundledDir, 'ffprobe', GPL_FFPROBE_BANNER);
  writeFakeBinary(pathDir, 'ffprobe', VALID_FFPROBE_BANNER);

  vi.stubEnv('PATH', pathDir);
  vi.spyOn(bundledFfmpegLookup, 'resolveDirs').mockReturnValue([bundledDir]);

  await expect(findVerifiedFfprobe()).rejects.toThrow('FFmpeg 许可证不合规');
});
