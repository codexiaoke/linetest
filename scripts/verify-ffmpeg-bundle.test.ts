import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import {
  findDisallowedDependencies,
  findDisallowedWindowsDependencies,
  parseOtoolDependencies,
  parsePeImportDlls,
  resolveDefaultFfmpegBundleDir,
  verifyFfmpegBundle,
} from './verify-ffmpeg-bundle.mjs';

const scriptPath = fileURLToPath(new URL('./verify-ffmpeg-bundle.mjs', import.meta.url));
const roots: string[] = [];
// 合成包的目标始终是 Darwin。在 Windows 上无法直接执行 POSIX 脚本，
// 仅替换读横幅的系统调用，配置解析和依赖许可校验仍执行原逻辑。
const banners = new Map<string, string>();
const darwin = {
  platform: 'darwin',
  ...(process.platform === 'win32'
    ? { readVersionBanner: (file: string) => banners.get(file) ?? '' }
    : {}),
} as const;
const notice = new URL('./ffmpeg-third-party-notices.txt', import.meta.url);

function createTempDir(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-verify-ffmpeg-')));
  roots.push(dir);
  return dir;
}

function writeFakeBinary(dir: string, binary: 'ffmpeg' | 'ffprobe', lines: readonly string[]) {
  const file = join(dir, binary);
  banners.set(file, lines.join('\n'));
  const body = lines.map((line) => `echo ${JSON.stringify(line)}`).join('\n');
  writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
}

function createValidBundleDir(root: string): string {
  const dir = join(root, 'darwin-arm64');
  mkdirSync(dir, { recursive: true });
  writeFakeBinary(dir, 'ffmpeg', [
    'ffmpeg version 9.1 Copyright (c) 2000-2026 the FFmpeg developers',
    'configuration: --disable-gpl --disable-nonfree --enable-libdav1d --enable-videotoolbox',
  ]);
  writeFakeBinary(dir, 'ffprobe', [
    'ffprobe version 9.1 Copyright (c) 2000-2026 the FFmpeg developers',
    'configuration: --disable-gpl --disable-nonfree --enable-libdav1d --enable-videotoolbox',
  ]);
  copyFileSync(notice, join(dir, 'THIRD_PARTY_NOTICES.txt'));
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
  banners.clear();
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
    ...darwin,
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
      ...darwin,
      bundleDir: dir,
      listDynamicDeps: () => SYSTEM_DEPS,
    });
    expect(result.status).toBe('failed');
    expect(result.errors.some((e) => e.includes('许可证不合规'))).toBe(true);

    const cli = spawnSync(process.execPath, [scriptPath, dir, '--platform', 'darwin'], {
      encoding: 'utf8',
    });
    expect(cli.status).toBe(1);
    // Windows CLI 对无法执行的目标二进制也必须失败关闭。
    expect(cli.stderr).toContain(process.platform === 'win32' ? '横幅校验失败' : '许可证不合规');
  },
);

it.each(['--enable-libaom', '--enable-libx264', '--enable-openssl'])(
  '即使仅依赖系统动态库，也拒绝混入 %s',
  (flag) => {
    const dir = createValidBundleDir(createTempDir());
    writeFakeBinary(dir, 'ffmpeg', [
      'ffmpeg version 9.1',
      `configuration: --enable-libdav1d ${flag}`,
    ]);
    const result = verifyFfmpegBundle({
      ...darwin,
      bundleDir: dir,
      listDynamicDeps: () => SYSTEM_DEPS,
    });
    expect(result.status).toBe('failed');
    expect(result.errors.join()).toContain('未授权');
  },
);

it.each(['LICENSE.md', 'BUILD-INFO.txt', 'THIRD_PARTY_NOTICES.txt'])(
  '缺少 %s 时校验失败（CLI 退出码为 1）',
  (missingFile) => {
    const root = createTempDir();
    const dir = createValidBundleDir(root);
    rmSync(join(dir, missingFile));

    const result = verifyFfmpegBundle({
      ...darwin,
      bundleDir: dir,
      listDynamicDeps: () => SYSTEM_DEPS,
    });
    expect(result.status).toBe('failed');
    expect(result.errors).toContain(`缺少必需文件或文件为空：${missingFile}`);

    const cli = spawnSync(process.execPath, [scriptPath, dir, '--platform', 'darwin'], {
      encoding: 'utf8',
    });
    expect(cli.status).toBe(1);
    expect(cli.stderr).toContain(missingFile);
  },
);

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
    ...darwin,
    bundleDir: dir,
    listDynamicDeps: () => parsed,
  });
  expect(result.status).toBe('failed');
  expect(result.errors.some((e) => e.includes('非系统库') && e.includes('libx264'))).toBe(true);
});

/** 构造最小合法 PE32+（x64）字节流，包含 .idata 节及指定 DLL 导入表供单测验证。 */
function buildSyntheticPe64(dllNames: readonly string[]): Buffer {
  const peOffset = 0x80;
  const optHeaderSize = 0xf0; // PE32+ 标准 240 字节（含 16 项 DataDirectory）
  const sectionTableOffset = peOffset + 24 + optHeaderSize;
  const idataFileOffset = 0x200;
  const idataRva = 0x2000;

  // 每个 IMAGE_IMPORT_DESCRIPTOR 占 20 字节，末尾 20 字节全零终止。
  const descriptorsSize = (dllNames.length + 1) * 20;
  const nameBuffers = dllNames.map((name) => Buffer.from(`${name}\0`, 'ascii'));
  const namesSize = nameBuffers.reduce((sum, b) => sum + b.length, 0);
  const idataSize = descriptorsSize + namesSize;

  const buf = Buffer.alloc(idataFileOffset + idataSize + 16);
  // DOS 头：MZ + e_lfanew
  buf.writeUInt16LE(0x5a4d, 0);
  buf.writeUInt32LE(peOffset, 0x3c);
  // PE\0\0 签名
  buf.writeUInt32LE(0x00004550, peOffset);
  // COFF FileHeader: Machine=AMD64, NumberOfSections=1, SizeOfOptionalHeader=0xf0
  buf.writeUInt16LE(0x8664, peOffset + 4);
  buf.writeUInt16LE(1, peOffset + 6);
  buf.writeUInt16LE(optHeaderSize, peOffset + 20);
  // Optional Header (PE32+): Magic=0x20b, NumberOfRvaAndSizes=16
  const optOffset = peOffset + 24;
  buf.writeUInt16LE(0x20b, optOffset);
  buf.writeUInt32LE(16, optOffset + 108);
  // DataDirectory[1] (Import Table): VirtualAddress + Size
  if (dllNames.length > 0) {
    buf.writeUInt32LE(idataRva, optOffset + 112 + 8);
    buf.writeUInt32LE(descriptorsSize, optOffset + 112 + 12);
  }
  // Section Header #0: .idata
  buf.write('.idata\0\0', sectionTableOffset, 'ascii');
  buf.writeUInt32LE(idataSize, sectionTableOffset + 8); // VirtualSize
  buf.writeUInt32LE(idataRva, sectionTableOffset + 12); // VirtualAddress
  buf.writeUInt32LE(idataSize, sectionTableOffset + 16); // SizeOfRawData
  buf.writeUInt32LE(idataFileOffset, sectionTableOffset + 20); // PointerToRawData

  let nameCursor = descriptorsSize;
  for (let i = 0; i < dllNames.length; i += 1) {
    const descOffset = idataFileOffset + i * 20;
    const nameBuf = nameBuffers[i];
    if (!nameBuf) continue;
    buf.writeUInt32LE(idataRva + nameCursor, descOffset + 12); // Name RVA
    nameBuf.copy(buf, idataFileOffset + nameCursor);
    nameCursor += nameBuf.length;
  }
  return buf;
}

it('纯 JS 解析 PE32+ 导入表并区分允许的 Windows 系统 DLL 与禁止的运行时/第三方 DLL', () => {
  const allowedDlls = [
    'KERNEL32.dll',
    'ADVAPI32.dll',
    'bcrypt.dll',
    'USER32.dll',
    'ole32.dll',
    'mfplat.dll',
    'msvcrt.dll',
    'api-ms-win-crt-runtime-l1-1-0.dll',
    'SHLWAPI.dll',
  ];
  const validPe = buildSyntheticPe64(allowedDlls);
  expect(parsePeImportDlls(validPe)).toEqual(allowedDlls);
  expect(findDisallowedWindowsDependencies(allowedDlls)).toEqual([]);
  expect(findDisallowedDependencies(allowedDlls, 'win32')).toEqual([]);

  const badDlls = [
    'KERNEL32.dll',
    'libwinpthread-1.dll',
    'libgcc_s_seh-1.dll',
    'libstdc++-6.dll',
    'zlib1.dll',
  ];
  const badPe = buildSyntheticPe64(badDlls);
  expect(parsePeImportDlls(badPe)).toEqual(badDlls);
  expect(findDisallowedDependencies(badDlls, 'win32')).toEqual([
    'libwinpthread-1.dll',
    'libgcc_s_seh-1.dll',
    'libstdc++-6.dll',
    'zlib1.dll',
  ]);

  expect(() => parsePeImportDlls(Buffer.from('not-a-pe'))).toThrow('无效的 PE 文件');
});

it('Windows 目标校验 .exe 文件、PE 导入表白名单与 -version 横幅', () => {
  expect(resolveDefaultFfmpegBundleDir('win32', 'x64')).toMatch(/vendor[/\\]ffmpeg[/\\]win32-x64$/);

  const root = createTempDir();
  const winDir = join(root, 'win32-x64');
  mkdirSync(winDir, { recursive: true });
  const goodPe = buildSyntheticPe64(['KERNEL32.dll', 'msvcrt.dll', 'mfplat.dll', 'ole32.dll']);
  writeFileSync(join(winDir, 'ffmpeg.exe'), goodPe);
  writeFileSync(join(winDir, 'ffprobe.exe'), goodPe);
  copyFileSync(notice, join(winDir, 'THIRD_PARTY_NOTICES.txt'));
  writeFileSync(join(winDir, 'LICENSE.md'), 'GNU LESSER GENERAL PUBLIC LICENSE Version 2.1\n');
  writeFileSync(join(winDir, 'BUILD-INFO.txt'), 'FFmpeg Version: 9.1\n');

  const okResult = verifyFfmpegBundle({
    bundleDir: winDir,
    platform: 'win32',
    arch: 'x64',
    readVersionBanner: (_path, binary) =>
      `${binary} version 9.1\nconfiguration: --disable-gpl --disable-nonfree --enable-libdav1d --enable-mediafoundation`,
  });
  expect(okResult.status).toBe('ok');
  expect(okResult.errors).toEqual([]);

  // 写入导入 libwinpthread-1.dll 的 PE，校验必须失败。
  writeFileSync(
    join(winDir, 'ffmpeg.exe'),
    buildSyntheticPe64(['KERNEL32.dll', 'libwinpthread-1.dll']),
  );
  const badPeResult = verifyFfmpegBundle({
    bundleDir: winDir,
    platform: 'win32',
    arch: 'x64',
    readVersionBanner: (_path, binary) =>
      `${binary} version 9.1\nconfiguration: --disable-gpl --disable-nonfree --enable-libdav1d --enable-mediafoundation`,
  });
  expect(badPeResult.status).toBe('failed');
  expect(
    badPeResult.errors.some((e) => e.includes('非系统库') && e.includes('libwinpthread-1.dll')),
  ).toBe(true);
});
