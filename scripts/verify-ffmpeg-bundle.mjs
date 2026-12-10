import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, URL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

/** 默认随包附带 FFmpeg 产物目录（macOS arm64）。 */
export const DEFAULT_FFMPEG_BUNDLE_DIR = join(
  root,
  'apps',
  'desktop',
  'vendor',
  'ffmpeg',
  'darwin-arm64',
);

const REQUIRED_FILES = ['ffmpeg', 'ffprobe', 'LICENSE.md', 'BUILD-INFO.txt'];
const ALLOWED_SYSTEM_LIB_PREFIXES = ['/System/Library/', '/usr/lib/'];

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

/** 判断动态库路径是否全部落在 macOS 系统框架与系统库目录内。 */
export function findDisallowedDependencies(deps) {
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
 * - 目录不存在时输出警告并返回 `status: 'missing'`（允许无随包二进制继续打包，运行时回退到 PATH）。
 * - 目录存在但缺文件、横幅不合规或链接了非系统库时返回 `status: 'failed'` 及全部错误详情。
 */
export function verifyFfmpegBundle(options = {}) {
  const bundleDir = options.bundleDir ?? DEFAULT_FFMPEG_BUNDLE_DIR;
  const platform = options.platform ?? process.platform;
  const readVersionBanner = options.readVersionBanner ?? defaultReadVersionBanner;
  const listDynamicDeps =
    options.listDynamicDeps ?? (platform === 'darwin' ? readOtoolDependencies : undefined);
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

  for (const name of REQUIRED_FILES) {
    const filePath = join(bundleDir, name);
    if (!isNonEmptyFile(filePath)) {
      errors.push(`缺少必需文件或文件为空：${name}`);
    }
  }

  for (const binary of ['ffmpeg', 'ffprobe']) {
    const binaryPath = join(bundleDir, binary);
    if (!isNonEmptyFile(binaryPath)) continue;

    try {
      const banner = readVersionBanner(binaryPath, binary);
      verifyBundledLicenseBanner(banner, binary);
    } catch (error) {
      errors.push(
        `${binary} 横幅校验失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (listDynamicDeps) {
      try {
        const deps = listDynamicDeps(binaryPath, binary);
        const disallowed = findDisallowedDependencies(deps);
        if (disallowed.length > 0) {
          errors.push(`${binary} 依赖了非系统库：${disallowed.join(', ')}`);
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

function isCliEntry() {
  const entry = process.argv[1];
  if (!entry) return false;
  return resolve(entry) === fileURLToPath(import.meta.url);
}

if (isCliEntry()) {
  const targetDir = process.argv[2] ? resolve(process.argv[2]) : DEFAULT_FFMPEG_BUNDLE_DIR;
  const result = verifyFfmpegBundle({ bundleDir: targetDir });
  if (result.status === 'failed') {
    console.error('随包 FFmpeg 许可证与依赖闸门校验失败：');
    for (const error of result.errors) console.error('  - ' + error);
    process.exitCode = 1;
  } else if (result.status === 'ok') {
    console.log(`随包 FFmpeg 许可证与系统库依赖校验通过：${result.bundleDir}`);
  }
}
