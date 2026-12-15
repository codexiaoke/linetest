import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import {
  findForbiddenLicenseSymbols,
  resolveDefaultSpeechRuntimeDir,
  verifySpeechRuntimeBundle,
  verifySpeechWorkerVersion,
  type VerifySpeechRuntimeBundleOptions,
} from './verify-speech-runtime.mjs';

const script = fileURLToPath(new URL('./verify-speech-runtime.mjs', import.meta.url));
const directories: string[] = [];
const worker = 'linetest-speech-worker';
const macCapi = 'libsherpa-onnx-c-api.dylib';
const macOrt = 'libonnxruntime.dylib';
const winCapi = 'sherpa-onnx-c-api.dll';
const winOrt = 'onnxruntime.dll';
const provider = 'onnxruntime_providers_shared.dll';
const notices = readFileSync(
  new URL('./speech-runtime-notices.txt', import.meta.url),
  'utf8',
).replaceAll('\r\n', '\n');
const version = {
  protocol: 'linetest-speech-worker/1',
  runtime: 'sherpa-onnx',
  version: '2.0.4',
  gplFree: true,
  capabilities: {
    asr: ['paraformer', 'sensevoice'],
    tts: ['kokoro', 'matcha', 'zipvoice', 'vits'],
  },
};

afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { force: true, recursive: true });
});

// 最小 PE32+ 夹具只有一个 .idata 节和一个被导入的 DLL，走真实的导入表解析。
function pe(dll: string) {
  const buf = Buffer.alloc(1024);
  buf.write('MZ');
  buf.writeUInt32LE(128, 60);
  buf.write('PE', 128);
  buf.writeUInt16LE(0x8664, 132);
  buf.writeUInt16LE(1, 134);
  buf.writeUInt16LE(240, 148);
  const optional = 152;
  buf.writeUInt16LE(0x20b, optional);
  buf.writeUInt32LE(16, optional + 108);
  buf.writeUInt32LE(0x2000, optional + 120);
  buf.writeUInt32LE(40, optional + 124);
  const table = optional + 240;
  buf.write('.idata', table);
  buf.writeUInt32LE(512, table + 8);
  buf.writeUInt32LE(0x2000, table + 12);
  buf.writeUInt32LE(512, table + 16);
  buf.writeUInt32LE(512, table + 20);
  buf.writeUInt32LE(0x2000 + 40, 512 + 12);
  buf.write(dll, 512 + 40);
  return buf;
}

function fixture(platform: 'darwin' | 'win32' = 'darwin') {
  const dir = mkdtempSync(join(tmpdir(), 'lt-speech-'));
  directories.push(dir);
  const arch = platform === 'darwin' ? 'arm64' : 'x64';
  writeFileSync(
    join(dir, 'BUILD-INFO.txt'),
    [
      'sherpa-onnx 2.0.4 (Apache-2.0)',
      'GPL-free: no GPL, LGPL or AGPL components',
      `Target: ${platform}-${arch}`,
    ].join('\n'),
  );
  writeFileSync(join(dir, 'THIRD_PARTY_NOTICES.txt'), notices);
  writeFileSync(
    join(dir, 'LICENSE'),
    notices.slice(notices.indexOf('sherpa-onnx LICENSE\n') + 'sherpa-onnx LICENSE\n'.length),
  );
  const options: VerifySpeechRuntimeBundleOptions = {
    bundleDir: dir,
    platform,
    arch,
    readVersionBanner: () => JSON.stringify(version),
  };
  if (platform === 'win32') {
    writeFileSync(join(dir, worker + '.exe'), pe(winCapi.toUpperCase()));
    writeFileSync(join(dir, winCapi), pe(winOrt));
    writeFileSync(join(dir, winOrt), pe(provider));
    writeFileSync(join(dir, provider), pe('KERNEL32.dll'));
    return { dir, options };
  }
  for (const name of [worker, macCapi, macOrt]) writeFileSync(join(dir, name), 'binary');
  return {
    dir,
    options: {
      ...options,
      inspectBinary: () => ({
        deps: [
          '@loader_path/' + macCapi,
          '@rpath/' + macOrt,
          '/usr/lib/libSystem.B.dylib',
          '/System/Library/Frameworks/CoreML.framework/Versions/A/CoreML',
        ],
        rpaths: ['@loader_path'],
        symbols: '_SherpaOnnxGetVersionStr',
      }),
    },
  };
}

it.each(['darwin', 'win32'] as const)(
  '%s 使用本目录运行库、合法许可和系统依赖时放行',
  (platform) => {
    const { options } = fixture(platform);
    const readVersionBanner = vi.fn(() => JSON.stringify(version) + '\n');
    expect(verifySpeechRuntimeBundle({ ...options, readVersionBanner })).toMatchObject({
      status: 'ok',
      errors: [],
    });
    expect(readVersionBanner).toHaveBeenCalledOnce();
    expect(resolveDefaultSpeechRuntimeDir(platform, options.arch)).toContain(
      `${platform}-${options.arch}`,
    );
  },
);

it.each([
  '/opt/homebrew/lib/libomp.dylib',
  '/usr/local/lib/libfoo.dylib',
  '/tmp/lib.dylib',
  '/usr/lib/../../tmp/lib.dylib',
  '@loader_path/../' + macOrt,
  '@rpath/missing.dylib',
])('拒绝依赖 %s，检查失败时不执行工作器', (dep) => {
  const { options } = fixture();
  const readVersionBanner = vi.fn();
  const result = verifySpeechRuntimeBundle({
    ...options,
    readVersionBanner,
    inspectBinary: () => ({ deps: [dep] }),
  });
  expect(result.status).toBe('failed');
  expect(result.errors.join()).toContain(dep);
  expect(readVersionBanner).not.toHaveBeenCalled();
});

it('即使库名在白名单中也拒绝外部搜索路径', () => {
  const { options } = fixture();
  const result = verifySpeechRuntimeBundle({
    ...options,
    inspectBinary: () => ({ deps: ['@rpath/' + macOrt], rpaths: ['/opt/homebrew/lib'] }),
  });
  expect(result.errors.join()).toContain('/opt/homebrew/lib');
});

it.each(['libwinpthread-1.dll', 'dbghelp.dll', 'SETUPAPI.dll', 'D:\\a\\onnxruntime.dll'])(
  '拒绝未授权 DLL %s',
  (name) => {
    const { dir, options } = fixture('win32');
    writeFileSync(join(dir, winOrt), pe(name));
    const result = verifySpeechRuntimeBundle(options);
    expect(result.status).toBe('failed');
    expect(result.errors.join()).toContain(name);
  },
);

it('已导入的可选 DLL 必须随包，损坏的 PE 文件不能放行', () => {
  const { dir, options } = fixture('win32');
  rmSync(join(dir, provider));
  expect(verifySpeechRuntimeBundle(options).errors.join()).toContain(provider);
  writeFileSync(join(dir, winOrt), 'not a PE');
  expect(verifySpeechRuntimeBundle(options).errors.join()).toContain('无效的 PE');
});

it('交叉打包也拒绝架构错误或未链接 C API 的工作器', () => {
  const { dir, options } = fixture('win32');
  const path = join(dir, worker + '.exe');
  const arm = pe(winCapi);
  arm.writeUInt16LE(0xaa64, 132);
  writeFileSync(path, arm);
  expect(verifySpeechRuntimeBundle(options).errors.join()).toContain('PE 架构不是 x64');
  writeFileSync(path, pe('kernel32.dll'));
  expect(verifySpeechRuntimeBundle(options).errors.join()).toContain('未链接 ' + winCapi);
});

it.each([
  'espeak_Initialize',
  'espeak_Synth',
  'libespeak',
  'piper_phonemize',
  'piper-phonemize',
  'espeak-ng',
  'GNU GENERAL PUBLIC LICENSE',
  'GNU LESSER GENERAL PUBLIC LICENSE',
  'GNU AFFERO GENERAL PUBLIC LICENSE',
])('符号表和二进制字节均拦截 %s', (marker) => {
  const { dir, options } = fixture();
  expect(findForbiddenLicenseSymbols('\0' + marker + '\0')).toContain(marker);
  appendFileSync(join(dir, macCapi), '\0WARNING: --unknown ' + marker + '\0');
  appendFileSync(join(dir, macOrt), Buffer.from(marker, 'utf16le'));
  const result = verifySpeechRuntimeBundle({
    ...options,
    inspectBinary: (path) => ({
      deps: ['/usr/lib/libc++.dylib'],
      symbols: basename(path) === worker ? marker : '',
    }),
  });
  expect(result.status).toBe('failed');
  for (const name of [worker, macCapi, macOrt])
    expect(result.errors.find((e) => e.startsWith(name))).toContain(marker);
});

it('额外的提供程序 DLL 也必须扫描', () => {
  const { dir, options } = fixture('win32');
  appendFileSync(join(dir, provider), '\0espeak_Synth\0');
  expect(verifySpeechRuntimeBundle(options).errors.join()).toContain('espeak_Synth');
});

it.each([worker, macCapi, macOrt, 'BUILD-INFO.txt', 'THIRD_PARTY_NOTICES.txt', 'LICENSE'])(
  '缺失 %s 时拒绝打包',
  (name) => {
    const { dir, options } = fixture();
    rmSync(join(dir, name));
    expect(verifySpeechRuntimeBundle(options).errors.join()).toContain(name);
  },
);

it.each(['BUILD-INFO.txt', 'LICENSE', 'THIRD_PARTY_NOTICES.txt'])('拒绝伪造的 %s', (name) => {
  const { dir, options } = fixture();
  writeFileSync(join(dir, name), 'sherpa-onnx 2.0.3 (GPL)');
  expect(verifySpeechRuntimeBundle(options).errors.join()).toContain(name);
});

it('只允许缺少整个可选目录，目录内混入额外库时 CLI 失败', () => {
  const { dir } = fixture();
  const missing = spawnSync(process.execPath, [script, join(dir, 'missing')], { encoding: 'utf8' });
  expect(missing.status).toBe(0);
  expect(missing.stderr).toContain('未找到随包语音运行库');
  writeFileSync(join(dir, 'unexpected.dylib'), 'extra');
  const bad = spawnSync(
    process.execPath,
    [script, dir, '--platform', 'darwin', '--arch', 'arm64'],
    { encoding: 'utf8' },
  );
  expect(bad.status).toBe(1);
  expect(bad.stderr).toContain('unexpected.dylib');
});

it.each([
  'bad JSON',
  JSON.stringify({ ...version, protocol: 'other' }),
  JSON.stringify({ ...version, gplFree: false }),
  JSON.stringify({ ...version, version: '2.0.3' }),
  JSON.stringify({ ...version, capabilities: {} }),
  'log\n' + JSON.stringify(version),
])('拒绝无效的 --version 输出 %s', (output) => {
  const { options } = fixture();
  expect(() => verifySpeechWorkerVersion(output)).toThrow();
  expect(
    verifySpeechRuntimeBundle({ ...options, readVersionBanner: () => output }).errors.join(),
  ).toContain('--version');
});

const nativeWorker = join(
  resolveDefaultSpeechRuntimeDir(),
  worker + (process.platform === 'win32' ? '.exe' : ''),
);

it.skipIf(!existsSync(nativeWorker))('上游弃用提示必须逐字匹配，不能使额外符号通过', () => {
  const win = process.platform === 'win32';
  const { dir, options } = fixture(win ? 'win32' : 'darwin');
  const name = win ? winCapi : macCapi;
  const original = readFileSync(join(resolveDefaultSpeechRuntimeDir(), name));
  const path = join(dir, name);
  writeFileSync(path, original);
  expect(verifySpeechRuntimeBundle(options).status).toBe('ok');
  appendFileSync(path, '\0piper_phonemize\0');
  expect(verifySpeechRuntimeBundle(options).errors.join()).toContain('piper_phonemize');
  const offset = original.indexOf('WARNING: --kokoro-lang');
  expect(offset).toBeGreaterThan(0);
  original[offset] = 0;
  writeFileSync(path, original);
  expect(verifySpeechRuntimeBundle(options).errors.join()).toContain('espeak-ng');
});

// 有本机构建时额外走真实 stdio，不要求单测联网下载运行库或语音模型。
it.skipIf(!existsSync(nativeWorker))(
  '常驻协议隔离坏行并保留 UTF-8、代理对、控制字符，shutdown 后停止读取',
  () => {
    const input = [
      String.raw`{"id":"中文\u4e00\uD83D\uDE00\n\"\\","op":"ping","nested":{"x":[-1.2e2,true,null,false]}}`,
      String.raw`{"id":"\uD800","op":"ping"}`,
      '{"id":"a","op":"ping","op":"shutdown"}',
      '{"id":"b","op":"ping"}{}',
      '{"id":"c","op":"transcribe"}',
      '{"id":"d","op":"load_asr","architecture":"other","model":"m","tokens":"t"}',
      '{"id":"e","op":"unload"}',
      '{"id":"f","op":"shutdown"}',
      '{"id":"g","op":"ping"}',
    ].join('\n');
    const result = spawnSync(nativeWorker, [], { input, encoding: 'utf8', timeout: 10000 });
    expect(result.status).toBe(0);
    expect(
      result.stdout
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line)),
    ).toMatchObject([
      { id: '中文一😀\n"\\', ok: true, loaded: { asr: null, tts: null } },
      { ok: false },
      { ok: false },
      { ok: false },
      { id: 'c', ok: false, code: 'invalid_audio' },
      { id: 'd', ok: false },
      { id: 'e', ok: true },
      { id: 'f', ok: true },
    ]);
    expect(spawnSync(nativeWorker, [], { input: '', timeout: 10000 }).status).toBe(0);
  },
);

it('禁用词校验覆盖 GPLv2、GPLv3 与无前缀 General Public License', () => {
  expect(findForbiddenLicenseSymbols('licensed under GPLv3')).toEqual(['GPLv3']);
  expect(findForbiddenLicenseSymbols('licensed under LGPLv2')).toEqual(['LGPLv2']);
  expect(findForbiddenLicenseSymbols('General Public License v3')).toEqual([
    'General Public License',
  ]);
  expect(findForbiddenLicenseSymbols('Apache License 2.0 / MIT')).toEqual([]);
});
