import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, URL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

/** 按平台与架构推导默认随包 FFmpeg 目录（apps/desktop/vendor/ffmpeg/<platform>-<arch>）。 */
export function resolveDefaultFfmpegBundleDir(platform = process.platform, arch = process.arch) {
  return join(root, 'apps', 'desktop', 'vendor', 'ffmpeg', `${platform}-${arch}`);
}

/** 当前宿主平台对应的默认随包附带 FFmpeg 产物目录。 */
export const DEFAULT_FFMPEG_BUNDLE_DIR = resolveDefaultFfmpegBundleDir();

const ALLOWED_SYSTEM_LIB_PREFIXES = ['/System/Library/', '/usr/lib/'];

/**
 * Windows 随包 FFmpeg 允许导入的系统 DLL 白名单（小写精确匹配，与 build-ffmpeg-lgpl-win.sh 同步）：
 * 仅允许 Windows 系统内置运行时、COM/外壳、加密与 Media Foundation 系统组件；
 * 严禁 libwinpthread / libgcc_s / libstdc++ / zlib1 等运行时或第三方编解码 DLL。
 */
const ALLOWED_WINDOWS_SYSTEM_DLLS = new Set([
  'kernel32.dll',
  'kernelbase.dll',
  'ntdll.dll',
  'msvcrt.dll',
  'ucrtbase.dll',
  'advapi32.dll',
  'sechost.dll',
  'bcrypt.dll',
  'bcryptprimitives.dll',
  'crypt32.dll',
  'ncrypt.dll',
  'user32.dll',
  'gdi32.dll',
  'ole32.dll',
  'oleaut32.dll',
  'combase.dll',
  'rpcrt4.dll',
  'shell32.dll',
  'shlwapi.dll',
  'propsys.dll',
  'version.dll',
  'psapi.dll',
  'userenv.dll',
  'mf.dll',
  'mfplat.dll',
  'mfreadwrite.dll',
  'mfuuid.dll',
  'strmiids.dll',
  'winmm.dll',
  'avrt.dll',
  'dxva2.dll',
  'd3d11.dll',
  'dxgi.dll',
  'evr.dll',
  'ws2_32.dll',
  'iphlpapi.dll',
]);

const ALLOWED_WINDOWS_APISET_PATTERN =
  /^(?:api-ms-win-crt-|api-ms-win-core-|ext-ms-win-)[a-z0-9._-]+\.dll$/i;

// 静态链接的库不会出现在 otool 或 PE 导入表里，必须同时限制显式启用项。
const allowedEnables = new Set([
  'static',
  'ffmpeg',
  'ffprobe',
  'indev=lavfi',
  'protocol=file',
  'protocol=pipe',
  'protocol=fd',
  'pthreads',
  'zlib',
  'videotoolbox',
  'audiotoolbox',
  'cross-compile',
  'w32threads',
  'mediafoundation',
  'libdav1d',
]);

/**
 * 校验随包 FFmpeg/FFprobe 的 `-version` 横幅：
 * 严禁出现 `--enable-gpl`、`--enable-nonfree`、`--enable-version3`，
 * 且必须包含可识别的版本行与 `configuration:` 行。
 */
export function verifyBundledLicenseBanner(versionText, binary) {
  if (/--enable-(?:gpl|nonfree|version3)\b/i.test(versionText)) {
    throw new Error(
      `随包 ${binary} 许可证不合规：禁止启用 --enable-gpl / --enable-nonfree / --enable-version3`,
    );
  }
  if (
    !new RegExp('^' + binary + ' version\\s', 'im').test(versionText) ||
    !/^\s*configuration:/im.test(versionText)
  ) {
    throw new Error(`无法确认随包 ${binary} 的构建配置及许可证横幅`);
  }
  const flags = [...versionText.matchAll(/--enable-([^\s'"]+)/gi)].map((match) => match[1]);
  const illegal = flags.filter((flag) => !allowedEnables.has(flag));
  if (illegal.length) throw new Error(`随包 ${binary} 含未授权构建项：${illegal.join(', ')}`);
  if (!flags.includes('libdav1d')) throw new Error(`随包 ${binary} 缺少 libdav1d`);
}

/** 解析 `otool -L` 输出，返回所有动态库依赖路径（跳过首行二进制自身路径）。 */
export function parseOtoolDependencies(output) {
  const lines = output.split(/\r?\n/);
  const deps = [];
  for (let i = 1; i < lines.length; i += 1) {
    const raw = lines[i]?.trim();
    if (!raw) continue;
    const path = raw.replace(/\s+\(compatibility version[\s\S]*$/, '').trim();
    if (path) deps.push(path);
  }
  return deps;
}

/** 使用 `otool -L` 读取 macOS 二进制动态库依赖列表。 */
export function readOtoolDependencies(binaryPath) {
  const output = execFileSync('otool', ['-L', binaryPath], {
    encoding: 'utf8',
    timeout: 10_000,
    killSignal: 'SIGKILL',
  });
  return parseOtoolDependencies(output);
}

/**
 * 纯 JS 解析 Windows PE32 / PE32+ 可执行文件的导入表（及延迟导入表），返回去重后的 DLL 名称列表。
 * 遇到截断、非法签名或越界 RVA 时直接抛错，避免把损坏二进制误判为“零外部依赖”。
 */
export function parsePeImportDlls(bytes) {
  const buffer = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const length = buffer.byteLength;
  const view = new DataView(buffer.buffer, buffer.byteOffset, length);

  if (length < 64 || view.getUint16(0, true) !== 0x5a4d) {
    throw new Error('无效的 PE 文件：缺少 MZ DOS 头');
  }
  const peOffset = view.getUint32(0x3c, true);
  if (peOffset + 24 > length || view.getUint32(peOffset, true) !== 0x00004550) {
    throw new Error('无效的 PE 文件：缺少 PE\\0\\0 签名');
  }

  const numberOfSections = view.getUint16(peOffset + 6, true);
  const sizeOfOptionalHeader = view.getUint16(peOffset + 20, true);
  const optionalHeaderOffset = peOffset + 24;
  if (optionalHeaderOffset + sizeOfOptionalHeader > length || sizeOfOptionalHeader < 96) {
    throw new Error('无效的 PE 文件：Optional Header 长度不足');
  }

  const magic = view.getUint16(optionalHeaderOffset, true);
  let numRvaOffset;
  let dataDirOffset;
  if (magic === 0x10b) {
    // PE32
    numRvaOffset = optionalHeaderOffset + 92;
    dataDirOffset = optionalHeaderOffset + 96;
  } else if (magic === 0x20b) {
    // PE32+ (x64)
    if (sizeOfOptionalHeader < 112) {
      throw new Error('无效的 PE32+ 文件：Optional Header 长度不足');
    }
    numRvaOffset = optionalHeaderOffset + 108;
    dataDirOffset = optionalHeaderOffset + 112;
  } else {
    throw new Error(`不支持的 PE Optional Header 魔数：0x${magic.toString(16)}`);
  }

  const numberOfRvaAndSizes = view.getUint32(numRvaOffset, true);
  const sectionTableOffset = optionalHeaderOffset + sizeOfOptionalHeader;
  if (sectionTableOffset + numberOfSections * 40 > length) {
    throw new Error('无效的 PE 文件：节表越界');
  }

  const sections = [];
  for (let i = 0; i < numberOfSections; i += 1) {
    const off = sectionTableOffset + i * 40;
    sections.push({
      virtualSize: view.getUint32(off + 8, true),
      virtualAddress: view.getUint32(off + 12, true),
      sizeOfRawData: view.getUint32(off + 16, true),
      pointerToRawData: view.getUint32(off + 20, true),
    });
  }

  const rvaToOffset = (rva) => {
    for (const sec of sections) {
      const span = Math.max(sec.virtualSize, sec.sizeOfRawData);
      if (rva >= sec.virtualAddress && rva < sec.virtualAddress + span) {
        const fileOffset = sec.pointerToRawData + (rva - sec.virtualAddress);
        if (fileOffset < length) return fileOffset;
      }
    }
    return -1;
  };

  const readAsciiCString = (offset) => {
    if (offset < 0 || offset >= length) return '';
    const maxEnd = Math.min(length, offset + 512);
    let end = offset;
    while (end < maxEnd && buffer[end] !== 0) end += 1;
    if (end >= maxEnd && buffer[end] !== 0) {
      throw new Error('无效的 PE 导入表：DLL 名称未以 NUL 结尾');
    }
    let result = '';
    for (let i = offset; i < end; i += 1) {
      result += String.fromCharCode(buffer[i]);
    }
    return result;
  };

  const seenLower = new Set();
  const dlls = [];
  const recordDll = (name) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (seenLower.has(key)) return;
    seenLower.add(key);
    dlls.push(trimmed);
  };

  // DataDirectory[1]: IMAGE_DIRECTORY_ENTRY_IMPORT（每项 20 字节 IMAGE_IMPORT_DESCRIPTOR）。
  if (
    numberOfRvaAndSizes > 1 &&
    dataDirOffset + 16 <= optionalHeaderOffset + sizeOfOptionalHeader
  ) {
    const importRva = view.getUint32(dataDirOffset + 8, true);
    if (importRva !== 0) {
      const baseOffset = rvaToOffset(importRva);
      if (baseOffset < 0) {
        throw new Error(`无效的 PE 导入表：无法映射导入目录 RVA 0x${importRva.toString(16)}`);
      }
      for (let i = 0; i < 4096; i += 1) {
        const entry = baseOffset + i * 20;
        if (entry + 20 > length) break;
        const origFirstThunk = view.getUint32(entry, true);
        const timeDateStamp = view.getUint32(entry + 4, true);
        const forwarderChain = view.getUint32(entry + 8, true);
        const nameRva = view.getUint32(entry + 12, true);
        const firstThunk = view.getUint32(entry + 16, true);
        if (
          origFirstThunk === 0 &&
          timeDateStamp === 0 &&
          forwarderChain === 0 &&
          nameRva === 0 &&
          firstThunk === 0
        ) {
          break;
        }
        if (nameRva === 0) continue;
        const nameOffset = rvaToOffset(nameRva);
        if (nameOffset < 0) {
          throw new Error(`无效的 PE 导入表：无法映射 DLL 名称 RVA 0x${nameRva.toString(16)}`);
        }
        recordDll(readAsciiCString(nameOffset));
      }
    }
  }

  // DataDirectory[13]: IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT（每项 32 字节 ImgDelayDescr）。
  if (
    numberOfRvaAndSizes > 13 &&
    dataDirOffset + 14 * 8 <= optionalHeaderOffset + sizeOfOptionalHeader
  ) {
    const delayRva = view.getUint32(dataDirOffset + 13 * 8, true);
    if (delayRva !== 0) {
      const baseOffset = rvaToOffset(delayRva);
      if (baseOffset < 0) {
        throw new Error(`无效的 PE 延迟导入表：无法映射 RVA 0x${delayRva.toString(16)}`);
      }
      for (let i = 0; i < 4096; i += 1) {
        const entry = baseOffset + i * 32;
        if (entry + 32 > length) break;
        const attrs = view.getUint32(entry, true);
        const nameAddr = view.getUint32(entry + 4, true);
        if (nameAddr === 0) break;
        // attrs bit 0 为 1 表示 RVA 寻址（现代 PE32+/MinGW/MSVC 标准）。
        if ((attrs & 1) !== 0) {
          const nameOffset = rvaToOffset(nameAddr);
          if (nameOffset < 0) {
            throw new Error(
              `无效的 PE 延迟导入表：无法映射 DLL 名称 RVA 0x${nameAddr.toString(16)}`,
            );
          }
          recordDll(readAsciiCString(nameOffset));
        }
      }
    }
  }

  return dlls;
}

/** 读取 Windows PE 二进制的导入 DLL 名称列表。 */
export function readPeImportDlls(binaryPath) {
  return parsePeImportDlls(readFileSync(binaryPath));
}

/** 判断 Windows 导入 DLL 是否属于允许的 Windows 系统内置 DLL。 */
export function isAllowedWindowsSystemDll(dllName) {
  const lower = dllName.trim().toLowerCase();
  return ALLOWED_WINDOWS_SYSTEM_DLLS.has(lower) || ALLOWED_WINDOWS_APISET_PATTERN.test(lower);
}

/** 过滤出不在 Windows 系统 DLL 白名单内的依赖。 */
export function findDisallowedWindowsDependencies(deps) {
  return deps.filter((dep) => !isAllowedWindowsSystemDll(dep));
}

/** 判断动态库依赖是否全部落在目标平台允许的系统库白名单内（默认按 macOS 规则，保持向后兼容）。 */
export function findDisallowedDependencies(deps, platform = 'darwin') {
  if (platform === 'win32') {
    return findDisallowedWindowsDependencies(deps);
  }
  return deps.filter(
    (dep) => !ALLOWED_SYSTEM_LIB_PREFIXES.some((prefix) => dep.startsWith(prefix)),
  );
}

function defaultReadVersionBanner(binaryPath) {
  const result = spawnSync(binaryPath, ['-version'], {
    encoding: 'utf8',
    timeout: 10_000,
    killSignal: 'SIGKILL',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `执行 -version 退出码异常（${result.status ?? result.signal ?? 'unknown'}）：${(result.stderr || result.stdout || '').trim()}`,
    );
  }
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
}

function isNonEmptyFile(filePath) {
  try {
    const stat = statSync(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

/**
 * 打包前随包 FFmpeg 许可证与依赖闸门。
 * - 支持按 `platform` / `arch` 选择目录与文件名（macOS 为 `ffmpeg`/`ffprobe` + `otool -L`；
 *   Windows 为 `ffmpeg.exe`/`ffprobe.exe` + 纯 JS PE 导入表解析）；
 * - 目录不存在时输出警告并返回 `status: 'missing'`（允许无随包二进制继续打包，运行时回退到 PATH）；
 * - 目录存在但缺文件、横幅不合规或链接了非系统库时返回 `status: 'failed'` 及全部错误详情。
 */
export function verifyFfmpegBundle(options = {}) {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const bundleDir = options.bundleDir ?? resolveDefaultFfmpegBundleDir(platform, arch);
  const readVersionBanner = options.readVersionBanner ?? defaultReadVersionBanner;
  const listDynamicDeps =
    options.listDynamicDeps ??
    (platform === 'darwin'
      ? readOtoolDependencies
      : platform === 'win32'
        ? readPeImportDlls
        : undefined);
  const skipVersionCheck = options.skipVersionCheck ?? false;
  const warn = options.warn ?? ((message) => console.warn(message));

  if (!existsSync(bundleDir)) {
    const warning = `警告：未找到随包 FFmpeg 目录（${bundleDir}），将继续打包；运行时将回退到自定义配置或本机 PATH。`;
    warn(warning);
    return { status: 'missing', bundleDir, warnings: [warning], errors: [] };
  }

  const errors = [];
  let isDir = false;
  try {
    isDir = statSync(bundleDir).isDirectory();
  } catch {
    // 非目录或无法读取时按 false 处理。
  }
  if (!isDir) {
    errors.push(`随包 FFmpeg 路径不是目录：${bundleDir}`);
    return { status: 'failed', bundleDir, warnings: [], errors };
  }

  const ext = platform === 'win32' ? '.exe' : '';
  const requiredFiles = [`ffmpeg${ext}`, `ffprobe${ext}`, 'LICENSE.md', 'BUILD-INFO.txt'];

  for (const name of requiredFiles) {
    const filePath = join(bundleDir, name);
    if (!isNonEmptyFile(filePath)) {
      errors.push(`缺少必需文件或文件为空：${name}`);
    }
  }

  // 与从固定源码 COPYING 生成的声明逐字比对，交叉构建跳过执行横幅时也必须随包。
  const notice = 'THIRD_PARTY_NOTICES.txt';
  try {
    const expected = readFileSync(join(root, 'scripts/ffmpeg-third-party-notices.txt'), 'utf8');
    if (readFileSync(join(bundleDir, notice), 'utf8') !== expected.replaceAll('\r\n', '\n'))
      errors.push(`${notice} 与 dav1d 许可声明不符`);
  } catch {
    errors.push(`缺少必需文件或文件为空：${notice}`);
  }

  for (const binary of ['ffmpeg', 'ffprobe']) {
    const fileName = `${binary}${ext}`;
    const binaryPath = join(bundleDir, fileName);
    if (!isNonEmptyFile(binaryPath)) continue;

    if (!skipVersionCheck) {
      try {
        const banner = readVersionBanner(binaryPath, binary);
        verifyBundledLicenseBanner(banner, binary);
      } catch (error) {
        errors.push(
          `${binary} 横幅校验失败：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    if (listDynamicDeps) {
      try {
        const deps = listDynamicDeps(binaryPath, binary);
        if (platform === 'win32' && deps.length === 0) {
          errors.push(`${binary} 未解析到任何 PE 导入 DLL，疑似文件损坏`);
        } else {
          const disallowed = findDisallowedDependencies(deps, platform);
          if (disallowed.length > 0) {
            errors.push(`${binary} 依赖了非系统库：${disallowed.join(', ')}`);
          }
        }
      } catch (error) {
        errors.push(
          `${binary} 动态库依赖检查失败：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  if (errors.length > 0) {
    return { status: 'failed', bundleDir, warnings: [], errors };
  }
  return { status: 'ok', bundleDir, warnings: [], errors: [] };
}

function parseCliArgs(argv) {
  let targetDir;
  let platform = process.env.LINETEST_FFMPEG_TARGET_PLATFORM || process.platform;
  let arch = process.env.LINETEST_FFMPEG_TARGET_ARCH || process.arch;
  let skipVersionCheck = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--platform' && argv[i + 1]) {
      platform = argv[i + 1];
      i += 1;
    } else if (arg === '--arch' && argv[i + 1]) {
      arch = argv[i + 1];
      i += 1;
    } else if (arg === '--skip-version-check') {
      skipVersionCheck = true;
    } else if (!arg.startsWith('-') && !targetDir) {
      targetDir = resolve(arg);
    }
  }

  return {
    bundleDir: targetDir ?? resolveDefaultFfmpegBundleDir(platform, arch),
    platform,
    arch,
    skipVersionCheck,
  };
}

function isCliEntry() {
  const entry = process.argv[1];
  if (!entry) return false;
  return resolve(entry) === fileURLToPath(import.meta.url);
}

if (isCliEntry()) {
  const cliOptions = parseCliArgs(process.argv.slice(2));
  const result = verifyFfmpegBundle(cliOptions);
  if (result.status === 'failed') {
    console.error('随包 FFmpeg 许可证与依赖闸门校验失败：');
    for (const error of result.errors) console.error('  - ' + error);
    process.exitCode = 1;
  } else if (result.status === 'ok') {
    console.log(`随包 FFmpeg 许可证与系统库依赖校验通过：${result.bundleDir}`);
  }
}
