import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import {
  findDisallowedDependencies,
  parseOtoolDependencies,
  verifyFfmpegBundle,
} from './verify-ffmpeg-bundle.mjs';

const scriptPath = fileURLToPath(new URL('./verify-ffmpeg-bundle.mjs', import.meta.url));
const roots: string[] = [];

function createTempDir(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-verify-ffmpeg-')));
  roots.push(dir);
  return dir;
}

function writeFakeBinary(dir: string, binary: 'ffmpeg' | 'ffprobe', lines: readonly string[]) {
  const file = join(dir, binary);
  const body = lines.map((line) => `echo ${JSON.stringify(line)}`).join('\n');
  writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
}

function createValidBundleDir(root: string): string {
  const dir = join(root, 'darwin-arm64');
  mkdirSync(dir, { recursive: true });
  writeFakeBinary(dir, 'ffmpeg', [
    'ffmpeg version 9.1 Copyright (c) 2000-2026 the FFmpeg developers',
    'configuration: --disable-gpl --disable-nonfree --enable-videotoolbox',
  ]);
  writeFakeBinary(dir, 'ffprobe', [
    'ffprobe version 9.1 Copyright (c) 2000-2026 the FFmpeg developers',
    'configuration: --disable-gpl --disable-nonfree --enable-videotoolbox',
  ]);
  writeFileSync(dir + '/LICENSE.md', 'GNU LESSER GENERAL PUBLIC LICENSE Version 2.1\n');
  writeFileSync(dir + '/BUILD-INFO.txt', 'FFmpeg Version: 9.1\n');
  return dir;
}

const SYSTEM_DEPS = [
  '/System/Library/Frameworks/VideoToolbox.framework/Versions/A/VideoToolbox',
  '/System/Library/Frameworks/AudioToolbox.framework/Versions/A/AudioToolbox',
  '/usr/lib/libz.1.dylib',
  '/usr/lib/libSystem.B.dylib',
];

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('vendor 目录缺失时打印警告并放行（CLI 退出码为 0）', () => {
  const root = createTempDir();
  const missingDir = join(root, 'missing-vendor');
  const warn = vi.fn();

  const result = verifyFfmpegBundle({ bundleDir: missingDir, warn });
  expect(result.status).toBe('missing');
  expect(result.errors).toEqual([]);
  expect(warn).toHaveBeenCalledOnce();
  expect(warn.mock.calls[0]?.[0]).toContain('未找到随包 FFmpeg 目录');

  const cli = spawnSync(process.execPath, [scriptPath, missingDir], { encoding: 'utf8' });
  expect(cli.status).toBe(0);
  expect(cli.stderr).toContain('未找到随包 FFmpeg 目录');
});

it('全部文件齐全、横幅合规且仅依赖系统库时校验通过', () => {
  const root = createTempDir();
  const dir = createValidBundleDir(root);
  const result = verifyFfmpegBundle({
    bundleDir: dir,
    listDynamicDeps: () => SYSTEM_DEPS,
  });
  expect(result.status).toBe('ok');
  expect(result.errors).toEqual([]);
});

it.each(['--enable-gpl', '--enable-nonfree', '--enable-version3'])(
  '横幅包含 %s 时校验失败（CLI 退出码为 1）',
  (flag) => {
    const root = createTempDir();
    const dir = createValidBundleDir(root);
    writeFakeBinary(dir, 'ffmpeg', [
      'ffmpeg version 9.1 Copyright (c) 2000-2026 the FFmpeg developers',
      `configuration: ${flag}`,
    ]);

    const result = verifyFfmpegBundle({
      bundleDir: dir,
      listDynamicDeps: () => SYSTEM_DEPS,
    });
    expect(result.status).toBe('failed');
    expect(result.errors.some((e) => e.includes('许可证不合规'))).toBe(true);

    const cli = spawnSync(process.execPath, [scriptPath, dir], { encoding: 'utf8' });
    expect(cli.status).toBe(1);
    expect(cli.stderr).toContain('许可证不合规');
  },
);

it.each(['LICENSE.md', 'BUILD-INFO.txt'])('缺少 %s 时校验失败（CLI 退出码为 1）', (missingFile) => {
  const root = createTempDir();
  const dir = createValidBundleDir(root);
  rmSync(join(dir, missingFile));

  const result = verifyFfmpegBundle({
    bundleDir: dir,
    listDynamicDeps: () => SYSTEM_DEPS,
  });
  expect(result.status).toBe('failed');
  expect(result.errors).toContain(`缺少必需文件或文件为空：${missingFile}`);

  const cli = spawnSync(process.execPath, [scriptPath, dir], { encoding: 'utf8' });
  expect(cli.status).toBe(1);
  expect(cli.stderr).toContain(missingFile);
});

it('依赖了非系统库时校验失败，并能准确解析 otool -L 输出', () => {
  const root = createTempDir();
  const dir = createValidBundleDir(root);
  const otoolSample = [
    '/path/to/ffmpeg:',
    '\t/System/Library/Frameworks/VideoToolbox.framework/Versions/A/VideoToolbox (compatibility version 1.0.0, current version 1.0.0)',
    '\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0, current version 1351.0.0)',
    '\t/opt/homebrew/opt/x264/lib/libx264.164.dylib (compatibility version 0.0.0, current version 0.0.0)',
    '\t@rpath/libcustom.dylib (compatibility version 1.0.0, current version 1.0.0)',
  ].join('\n');

  const parsed = parseOtoolDependencies(otoolSample);
  expect(parsed).toEqual([
    '/System/Library/Frameworks/VideoToolbox.framework/Versions/A/VideoToolbox',
    '/usr/lib/libSystem.B.dylib',
    '/opt/homebrew/opt/x264/lib/libx264.164.dylib',
    '@rpath/libcustom.dylib',
  ]);
  expect(findDisallowedDependencies(parsed)).toEqual([
    '/opt/homebrew/opt/x264/lib/libx264.164.dylib',
    '@rpath/libcustom.dylib',
  ]);

  const result = verifyFfmpegBundle({
    bundleDir: dir,
    listDynamicDeps: () => parsed,
  });
  expect(result.status).toBe('failed');
  expect(result.errors.some((e) => e.includes('非系统库') && e.includes('libx264'))).toBe(true);
});
