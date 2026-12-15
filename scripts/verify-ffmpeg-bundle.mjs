import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { parsePeImportDlls, readPeImportDlls } from './lib/pe-imports.mjs';

export { parsePeImportDlls, readPeImportDlls };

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

function resolveDepsReader(platform, customReader) {
  if (customReader) return customReader;
  if (platform === 'darwin') return readOtoolDependencies;
  if (platform === 'win32') return readPeImportDlls;
  return undefined;
}

function checkThirdPartyNotices(bundleDir, errors) {
  const notice = 'THIRD_PARTY_NOTICES.txt';
  try {
    const expected = readFileSync(join(root, 'scripts/ffmpeg-third-party-notices.txt'), 'utf8');
    if (readFileSync(join(bundleDir, notice), 'utf8') !== expected.replaceAll('\r\n', '\n')) {
      errors.push(`${notice} 与 dav1d 许可声明不符`);
    }
  } catch {
    errors.push(`缺少必需文件或文件为空：${notice}`);
  }
}

function verifyBinaryDeps(binary, binaryPath, { platform, listDynamicDeps }, errors) {
  if (!listDynamicDeps) return;
  try {
    const deps = listDynamicDeps(binaryPath, binary);
    if (platform === 'win32' && deps.length === 0) {
      errors.push(`${binary} 未解析到任何 PE 导入 DLL，疑似文件损坏`);
      return;
    }
    const disallowed = findDisallowedDependencies(deps, platform);
    if (disallowed.length > 0) {
      errors.push(`${binary} 依赖了非系统库：${disallowed.join(', ')}`);
    }
  } catch (error) {
    errors.push(
      `${binary} 动态库依赖检查失败：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function verifySingleBinary(binary, binaryPath, ctx, errors) {
  if (!isNonEmptyFile(binaryPath)) return;
  if (!ctx.skipVersionCheck) {
    try {
      verifyBundledLicenseBanner(ctx.readVersionBanner(binaryPath, binary), binary);
    } catch (error) {
      errors.push(
        `${binary} 横幅校验失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  verifyBinaryDeps(binary, binaryPath, ctx, errors);
}

/**
 * 打包前随包 FFmpeg 许可证与依赖闸门。
 * - 支持按 `platform` / `arch` 选择目录与文件名（macOS 为 `ffmpeg`/`ffprobe` + `otool -L`；
 *   Windows 为 `ffmpeg.exe`/`ffprobe.exe` + 纯 JS PE 导入表解析）；
 * - 目录不存在时输出警告并返回 `status: 'missing'`（允许无随包二进制继续打包，运行时回退到 PATH）；
 * - 目录存在但缺文件、横幅不合规或链接了非系统库时返回 `status: 'failed'` 及全部错误详情。
 */
function isDirectoryPath(filePath) {
  try {
    return statSync(filePath).isDirectory();
  } catch {
    return false;
  }
}

export function verifyFfmpegBundle(options = {}) {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const bundleDir = options.bundleDir ?? resolveDefaultFfmpegBundleDir(platform, arch);
  const ctx = {
    platform,
    readVersionBanner: options.readVersionBanner ?? defaultReadVersionBanner,
    listDynamicDeps: resolveDepsReader(platform, options.listDynamicDeps),
    skipVersionCheck: options.skipVersionCheck ?? false,
  };
  const warn = options.warn ?? ((message) => console.warn(message));

  if (!existsSync(bundleDir)) {
    const warning = `警告：未找到随包 FFmpeg 目录（${bundleDir}），将继续打包；运行时将回退到自定义配置或本机 PATH。`;
    warn(warning);
    return { status: 'missing', bundleDir, warnings: [warning], errors: [] };
  }
  if (!isDirectoryPath(bundleDir)) {
    return {
      status: 'failed',
      bundleDir,
      warnings: [],
      errors: [`随包 FFmpeg 路径不是目录：${bundleDir}`],
    };
  }

  const errors = [];
  const ext = platform === 'win32' ? '.exe' : '';
  for (const name of [`ffmpeg${ext}`, `ffprobe${ext}`, 'LICENSE.md', 'BUILD-INFO.txt']) {
    if (!isNonEmptyFile(join(bundleDir, name))) {
      errors.push(`缺少必需文件或文件为空：${name}`);
    }
  }
  // 与从固定源码 COPYING 生成的声明逐字比对，交叉构建跳过执行横幅时也必须随包。
  checkThirdPartyNotices(bundleDir, errors);
  for (const binary of ['ffmpeg', 'ffprobe']) {
    verifySingleBinary(binary, join(bundleDir, `${binary}${ext}`), ctx, errors);
  }
  return errors.length > 0
    ? { status: 'failed', bundleDir, warnings: [], errors }
    : { status: 'ok', bundleDir, warnings: [], errors: [] };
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
