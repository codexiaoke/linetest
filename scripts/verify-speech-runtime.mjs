import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isAllowedWindowsSystemDll, readOtoolDependencies } from './verify-ffmpeg-bundle.mjs';
import { parsePeImportDlls } from './lib/pe-imports.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const version = '2.0.4';
const worker = 'linetest-speech-worker';
const libraries = {
  darwin: ['libsherpa-onnx-c-api.dylib', 'libonnxruntime.dylib'],
  win32: ['sherpa-onnx-c-api.dll', 'onnxruntime.dll'],
};
const provider = 'onnxruntime_providers_shared.dll';
const notice = 'THIRD_PARTY_NOTICES.txt';
const info = 'BUILD-INFO.txt';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** 与 electron-builder.yml 中按目标平台复制的目录保持一致。 */
export function resolveDefaultSpeechRuntimeDir(platform = process.platform, arch = process.arch) {
  return join(root, 'apps', 'desktop', 'vendor', 'speech-runtime', `${platform}-${arch}`);
}

/** 符号表与字节流使用相同的禁用清单，不能仅凭工作器自报 GPL-free 放行。 */
export function findForbiddenLicenseSymbols(text) {
  const pattern =
    /espeak_[a-z0-9_]+|libespeak|piper[-_]phonemize|espeak-ng|(?:GNU\s+(?:(?:LIBRARY|LESSER|AFFERO)\s+)?)?GENERAL\s+PUBLIC\s+LICENSE|\b[AL]?GPL(?:-[123]\.0|v[23])\b|SPDX-License-Identifier:\s*(?:A|L)?GPL/gi;
  return [...new Set(text.match(pattern) ?? [])];
}

// 2.0.4 两个平台的 C API 均有六条弃用提示，明确说明旧选项失效或示例需外部工具。
// 仅按完整、以 NUL 分隔的六条原文联合摘要分类。多一条、少一条、改一字均重新报错。
// 不改写上游二进制，不对 nm 符号、导入表、工作器或其他库作此处理。
function auditBytes(bytes, isCapi) {
  let text = bytes.toString('latin1');
  if (isCapi) {
    const diagnostics = (text.match(/(?<=\0)WARNING: --[^\0]{1,300}\0/g) ?? [])
      .filter((s) => /piper_phonemize|espeak-ng/.test(s))
      .sort();
    const digest = sha256(Buffer.from(diagnostics.join(''), 'latin1'));
    if (digest === '5355516371702553ec19d4c0c21babdc54b988209b4c1d7a8e25e552ff4b96bb') {
      for (const line of diagnostics) text = text.replace(line, '\0');
    }
  }
  const hits = findForbiddenLicenseSymbols(text);
  // PE 资源也可能用 UTF-16LE 存储依赖和许可字符串。
  for (const offset of [0, 1]) {
    const wide = bytes.toString('utf16le', offset);
    hits.push(...findForbiddenLicenseSymbols(wide));
  }
  return hits;
}

/** 动态库必须就在包内，系统路径不能借由 .. 越出白名单。 */
export function findDisallowedSpeechDependencies(deps, platform, bundled) {
  return deps.filter((dep) => {
    if (platform === 'win32') {
      const name = dep.toLowerCase();
      return !isAllowedWindowsSystemDll(name) && !bundled.includes(name);
    }
    if (dep.split('/').includes('..')) return true;
    if (/^\/(?:System\/Library|usr\/lib)\//.test(dep)) return false;
    const local = /^@(?:loader_path|rpath)\/([^/]+)$/.exec(dep);
    return !local || !bundled.includes(local[1]);
  });
}

/** 核对实际链接到的版本与协议，日志混入 stdout 也会导致自检失败。 */
export function verifySpeechWorkerVersion(output) {
  const v = JSON.parse(output.trim());
  if (
    output.trim().includes('\n') ||
    v?.protocol !== 'linetest-speech-worker/1' ||
    v.runtime !== 'sherpa-onnx' ||
    v.version !== version ||
    v.gplFree !== true ||
    JSON.stringify(v.capabilities?.asr) !== '["paraformer","sensevoice"]' ||
    JSON.stringify(v.capabilities?.tts) !== '["kokoro","matcha","zipvoice","vits"]'
  )
    throw new Error('工作器协议、运行库版本、能力或许可标志不符');
}

function execute(cmd, args) {
  return execFileSync(cmd, args, {
    encoding: 'utf8',
    timeout: 15_000,
    killSignal: 'SIGKILL',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 8 * 1024 * 1024,
  });
}

function inspectBinary(path, platform, bytes) {
  if (platform === 'win32') {
    const deps = parsePeImportDlls(bytes);
    if (bytes.readUInt16LE(bytes.readUInt32LE(60) + 4) !== 0x8664)
      throw new Error('PE 架构不是 x64');
    return { deps };
  }
  const commands = execute('otool', ['-l', path]);
  const rpaths = [...commands.matchAll(/cmd LC_RPATH\s+cmdsize \d+\s+path (.+?) \(offset /g)].map(
    (m) => m[1],
  );
  const symbols = ['-gU', '-u'].map((flag) => execute('nm', [flag, path])).join('\n');
  return { deps: readOtoolDependencies(path), symbols, rpaths };
}

function checkBinary(name, ctx, errors) {
  const path = join(ctx.bundleDir, name);
  const bytes = readFileSync(path);
  const hits = auditBytes(bytes, name === ctx.libs[0]);
  const { deps, symbols = '', rpaths = [] } = ctx.inspect(path, ctx.platform, bytes);
  hits.push(...findForbiddenLicenseSymbols(symbols));
  if (hits.length) errors.push(`${name} 含禁用符号或字符串：${hits.join(', ')}`);
  if (!deps.length) errors.push(`${name} 动态库依赖为空`);
  // 跨平台无法执行 --version 时也要确认工作器实际链接了 C API 和推理后端。
  const required = name === ctx.exe ? ctx.libs[0] : name === ctx.libs[0] ? ctx.libs[1] : null;
  if (required && !deps.some((dep) => dep.toLowerCase().split('/').at(-1) === required))
    errors.push(`${name} 未链接 ${required}`);
  const external = rpaths.filter((path) => path !== '@loader_path');
  if (external.length) errors.push(`${name} 含外部搜索路径：${external.join(', ')}`);
  // 固定版 ONNX Runtime 还导入两个 Windows 系统组件。仅对已核验的该 DLL 开放。
  const allowed = [...ctx.libs];
  if (
    name === 'onnxruntime.dll' &&
    sha256(bytes) === '7f66f939a881baf4f46a2216496798edf4a1429878b646d12674aa62f27d8a25'
  ) {
    allowed.push('dbghelp.dll', 'setupapi.dll');
  }
  const illegal = findDisallowedSpeechDependencies(deps, ctx.platform, allowed);
  if (illegal.length) errors.push(`${name} 依赖了未授权的库：${illegal.join(', ')}`);
}

function checkNotices(ctx, errors) {
  const read = (name) => readFileSync(join(ctx.bundleDir, name), 'utf8').replaceAll('\r\n', '\n');
  const expected = readFileSync(
    join(root, 'scripts/speech-runtime-notices.txt'),
    'utf8',
  ).replaceAll('\r\n', '\n');
  if (read(notice) !== expected) errors.push(`${notice} 与第三方许可声明不符`);
  if (
    sha256(read('LICENSE')) !== 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30'
  )
    errors.push('LICENSE 与上游 Apache-2.0 原文不符');
  for (const file of [info, notice]) {
    const lines = read(file).split('\n');
    if (
      !lines.includes(`sherpa-onnx ${version} (Apache-2.0)`) ||
      !lines.includes('GPL-free: no GPL, LGPL or AGPL components')
    ) {
      errors.push(`${file} 版本或许可声明错误`);
    }
  }
  const metadata = read(info);
  if (
    !metadata.split('\n').includes(`Target: ${ctx.platform}-${ctx.arch}`) ||
    findForbiddenLicenseSymbols(metadata).length
  )
    errors.push('BUILD-INFO.txt 平台或依赖不符');
}

function checkFiles(ctx, errors) {
  const files = readdirSync(ctx.bundleDir);
  if (ctx.platform === 'win32' && files.includes(provider)) ctx.libs.push(provider);
  const required = [ctx.exe, ...ctx.libs, 'LICENSE', info, notice];
  for (const name of files) {
    if (!required.includes(name)) errors.push(`未授权的随包文件：${name}`);
  }
  for (const name of required) {
    const st = lstatSync(join(ctx.bundleDir, name), { throwIfNoEntry: false });
    if (!st?.isFile() || !st.size) errors.push(`缺少必需文件或文件为空：${name}`);
  }
}

function checkRuntime(ctx, options, errors) {
  checkFiles(ctx, errors);
  if (errors.length) return;
  checkNotices(ctx, errors);
  for (const name of [ctx.exe, ...ctx.libs]) {
    try {
      checkBinary(name, ctx, errors);
    } catch (e) {
      errors.push(`${name} 依赖或符号检查失败：${e.message}`);
    }
  }
  // 静态检查通过后才允许执行工作器。跨平台打包仍逐个检查 PE 导入和二进制内容。
  const native = ctx.platform === process.platform && ctx.arch === process.arch;
  if (!errors.length && (native || options.readVersionBanner)) {
    const path = join(ctx.bundleDir, ctx.exe);
    try {
      verifySpeechWorkerVersion(options.readVersionBanner?.(path) ?? execute(path, ['--version']));
    } catch (e) {
      errors.push(`--version 校验失败：${e.message}`);
    }
  }
}

/** 缺少整个目录时允许不带语音工作器打包。已有产物中的损坏、链接和未知文件均拒绝。 */
export function verifySpeechRuntimeBundle(options = {}) {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const bundleDir = resolve(options.bundleDir ?? resolveDefaultSpeechRuntimeDir(platform, arch));
  const errors = [];
  try {
    const stat = lstatSync(bundleDir, { throwIfNoEntry: false });
    if (!stat) {
      const message = `未找到随包语音运行库，跳过可选资源（${bundleDir}）`;
      (options.warn ?? console.warn)(message);
      return { status: 'missing', bundleDir, warnings: [message], errors };
    }
    if (!stat.isDirectory()) throw new Error('语音运行库路径不是普通目录');
    if (!['darwin-arm64', 'win32-x64'].includes(`${platform}-${arch}`))
      throw new Error('不支持的语音运行库平台');
    checkRuntime(
      {
        bundleDir,
        platform,
        arch,
        exe: platform === 'win32' ? worker + '.exe' : worker,
        libs: [...libraries[platform]],
        inspect: options.inspectBinary ?? inspectBinary,
      },
      options,
      errors,
    );
  } catch (e) {
    errors.push(e.message);
  }
  return { status: errors.length ? 'failed' : 'ok', bundleDir, warnings: [], errors };
}

function verifyOrThrow(options) {
  const result = verifySpeechRuntimeBundle(options);
  if (result.status === 'failed')
    throw new Error('语音运行库校验失败\n' + result.errors.join('\n'));
  if (result.status === 'ok')
    console.log(`语音运行库许可、依赖及禁用符号检查通过：${result.bundleDir}`);
}

/** 按打包目标选择资源，不能误查交叉构建宿主机的目录。 */
export function beforePack({ electronPlatformName: platform }) {
  if (platform === 'darwin') verifyOrThrow({ platform, arch: 'arm64' });
  if (platform === 'win32') verifyOrThrow({ platform, arch: 'x64' });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { platform: { type: 'string' }, arch: { type: 'string' } },
    });
    if (positionals.length > 1) throw new Error('仅允许一个运行库目录');
    verifyOrThrow({ ...values, bundleDir: positionals[0] });
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
