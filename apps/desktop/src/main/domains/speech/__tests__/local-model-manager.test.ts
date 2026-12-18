import { execFileSync } from 'node:child_process';
import { fixtureLink } from '../../__tests__/fixture-link.js';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync, gzipSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  LocalModelsSnapshotSchema,
  RecommendedLocalModelSchema,
  type RecommendedLocalModel,
} from '@linetest/contracts';
import * as projects from '../../../infra/config/projects-directory.js';
import {
  LocalModelManager,
  LOCAL_MODEL_CATALOG,
  RECOMMENDED_LOCAL_MODELS,
  detectLocalModel,
  extractModelArchive,
} from '../models/index.js';

let root: string;
let library: string;
let manager: LocalModelManager;
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-local-models-')));
  library = join(root, 'library');
  fetchMock.mockReset();
  manager = new LocalModelManager({ modelsDirectory: library, fetch: fetchMock });
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

function fixture(directory: string, files: string[]) {
  mkdirSync(directory, { recursive: true });
  for (const file of files) writeFileSync(join(directory, file), 'test');
  return directory;
}

// 手写最小归档头，恶意路径可逐字节保留，不经打包工具归一化。
function tarEntry(name: string, type = '0', data = 'test') {
  const header = Buffer.alloc(512);
  header.write(name);
  header.write(data.length.toString(8).padStart(11, '0'), 124);
  header.fill(32, 148, 156);
  header.write(type, 156);
  header.write('ustar', 257);
  const sum = header.reduce((total, n) => total + n, 0);
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  const bytes = Buffer.alloc(512);
  bytes.write(data);
  return Buffer.concat([header, bytes]);
}

function zip(name: string, mode = 0o100644, size = 4) {
  const data = Buffer.from('test');
  const packed = deflateRawSync(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc32(data), 14);
  local.writeUInt32LE(packed.length, 18);
  local.writeUInt32LE(size, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  local.copy(central, 6, 4);
  central.writeUInt32LE(mode * 65536, 38);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + packed.length, 16);
  return Buffer.concat([local, Buffer.from(name), packed, central, Buffer.from(name), end]);
}

function sourceFile(relativePath: string, bytes: Buffer, format: 'tar.gz' | 'none' = 'none') {
  return {
    mirrors: ['https://public.example/' + relativePath],
    relativePath,
    archiveFormat: format,
    sizeBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

const archive = gzipSync(
  Buffer.concat([
    tarEntry('paraformer-zh/model.int8.onnx'),
    tarEntry('paraformer-zh/tokens.txt'),
    Buffer.alloc(1024),
  ]),
);
const vad = Buffer.from('vad');
const id = 'asr-paraformer-zh';
function downloader() {
  const original = RECOMMENDED_LOCAL_MODELS.find((model) => model.id === id);
  if (!original) throw new Error('缺少测试用识别模型');
  const model: RecommendedLocalModel = {
    ...original,
    estimatedBytes: archive.length + vad.length,
    files: [sourceFile('model.tar.gz', archive, 'tar.gz'), sourceFile('silero_vad.onnx', vad)],
  };
  manager = new LocalModelManager({ modelsDirectory: library, catalog: [model], fetch: fetchMock });
}

function partial() {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(archive.subarray(0, 8));
      },
    }),
  );
}

it('七个模型标识与下载文件通过契约，商用推荐不混入受限权重', async () => {
  expect(LOCAL_MODEL_CATALOG.map((m) => m.id)).toEqual([
    'asr-sensevoice-zh-en',
    'asr-paraformer-zh',
    'tts-kokoro-zh-en',
    'tts-matcha-zh-en',
    'tts-zipvoice-clone',
    'tts-qwen3-mlx-custom',
    'tts-qwen3-mlx-base',
  ]);
  for (const item of LOCAL_MODEL_CATALOG) {
    expect(RecommendedLocalModelSchema.parse(item)).toEqual(item);
    expect(
      item.files.every((file) => file.mirrors.every((url) => url.startsWith('https://'))),
    ).toBe(true);
    if (item.hardware.appleSiliconOnly)
      expect(item.files.map((f) => f.relativePath)).toContain('speech_tokenizer/model.safetensors');
  }
  expect(RECOMMENDED_LOCAL_MODELS).toHaveLength(5);
  expect(RECOMMENDED_LOCAL_MODELS.every((m) => ['Apache-2.0', 'MIT'].includes(m.licenseSpdx))).toBe(
    true,
  );
  await expect(manager.downloadModel('tts-zipvoice-clone')).rejects.toThrow('推荐模型');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('下载中暂停保留断点，重建管理器续传并在全部文件通过校验后发布', async () => {
  downloader();
  fetchMock.mockResolvedValueOnce(partial());
  const statuses: string[] = [];
  const update = vi.fn((state: { status: string; receivedBytes: number }) => {
    statuses.push(state.status);
    if (state.receivedBytes === 8 && state.status === 'downloading') void manager.pauseDownload(id);
  });
  await manager.downloadModel(id, { onUpdate: update });
  expect(statuses.at(-1)).toBe('paused');
  const part = join(library, '.download-' + id, 'model.tar.gz.part');
  expect(readFileSync(part)).toEqual(archive.subarray(0, 8));
  expect(manager.listInstalled()).toEqual([]);
  downloader();
  fetchMock
    .mockResolvedValueOnce(
      new Response(archive.subarray(8), {
        status: 206,
        headers: { 'Content-Range': 'bytes 8-' + (archive.length - 1) + '/' + archive.length },
      }),
    )
    .mockResolvedValueOnce(new Response(vad));
  const mounted: string[] = [];
  const installed = await manager.downloadModel(id, {
    onUpdate: (task) => {
      statuses.push(task.status);
      if (existsSync(join(library, id))) mounted.push(task.status);
    },
  });
  expect(new Headers(fetchMock.mock.calls[1]?.[1]?.headers).get('Range')).toBe('bytes=8-');
  expect(statuses).toEqual(expect.arrayContaining(['extracting', 'verifying', 'completed']));
  expect(mounted).toEqual(['completed']);
  expect(existsSync(part)).toBe(false);
  expect(JSON.parse(readFileSync(join(library, id, 'linetest-model.json'), 'utf8'))).toEqual(
    installed,
  );
  expect((await manager.snapshot()).downloads[0]).toMatchObject({
    status: 'completed',
    receivedBytes: archive.length + vad.length,
  });
  expect(manager.resolveInstalledModel(id).settings).toMatchObject({
    architecture: 'paraformer',
    model: join(library, id, 'paraformer-zh/model.int8.onnx'),
    vadModel: join(library, id, 'silero_vad.onnx'),
  });
  await manager.deleteModel(id);
  expect(existsSync(join(library, id))).toBe(false);
});

it('取消在途或暂停的任务都清除临时文件，重复下载与并发迁移不会争写', async () => {
  downloader();
  for (const pause of [true, false]) {
    fetchMock.mockResolvedValueOnce(partial());
    const pending = manager.downloadModel(id);
    await expect(manager.downloadModel(id)).rejects.toThrow('正在处理');
    await expect(manager.migrateModelsDirectory(join(root, 'next'))).rejects.toThrow('任务结束');
    await vi.waitFor(async () =>
      expect((await manager.snapshot()).downloads[0]?.receivedBytes).toBe(8),
    );
    if (pause) await manager.pauseDownload(id);
    await manager.cancelDownload(id);
    await pending;
    expect((await manager.snapshot()).downloads[0]?.status).toBe('cancelled');
    expect(readdirSync(library)).toEqual([]);
  }
});

it('哈希不符不发布，快照中没有原始异常和下载地址', async () => {
  downloader();
  fetchMock.mockResolvedValueOnce(new Response(Buffer.alloc(archive.length)));
  await expect(manager.downloadModel(id)).rejects.toThrow('校验失败');
  const snapshot = await manager.snapshot();
  expect(snapshot.installed).toEqual([]);
  expect(snapshot.downloads[0]?.status).toBe('failed');
  expect(JSON.stringify(snapshot)).not.toContain('public.example');
});

it.each(['../escape', 'ok/../../escape', '/tmp/escape', 'C:/escape', 'a\\..\\escape', 'nul\0byte'])(
  '拒绝 tar 与 zip 非法路径 %s',
  async (name) => {
    const input = join(root, 'archive');
    const output = join(root, 'output');
    writeFileSync(input, gzipSync(Buffer.concat([tarEntry('good'), tarEntry(name)])));
    await expect(extractModelArchive(input, output, 'tar.gz')).rejects.toThrow();
    writeFileSync(input, zip(name));
    await expect(extractModelArchive(input, output, 'zip')).rejects.toThrow();
    expect(readdirSync(root)).toEqual(['archive']);
  },
);

it('解包多文件模型不在同一归档句柄上累积关闭监听器', async () => {
  const warnings = vi.spyOn(process, 'emitWarning');
  const input = join(root, 'many.tar.gz');
  const output = join(root, 'unpacked');
  const files = Array.from({ length: 16 }, (_, i) => tarEntry('file-' + i));
  writeFileSync(input, gzipSync(Buffer.concat([...files, Buffer.alloc(1024)])));
  await extractModelArchive(input, output, 'tar.gz');
  expect(readdirSync(output)).toHaveLength(files.length);
  expect(warnings.mock.calls.map(([warning]) => String(warning)).join(' ')).not.toContain(
    'MaxListenersExceededWarning',
  );
});

it('拒绝 tar 符号链接、硬链接、ZIP 符号链接与伪造大小，失败不留半成品', async () => {
  const input = join(root, 'archive');
  const output = join(root, 'out');
  for (const type of ['1', '2', '3']) {
    writeFileSync(input, gzipSync(tarEntry('link', type)));
    await expect(extractModelArchive(input, output, 'tar.gz')).rejects.toThrow();
  }
  for (const bytes of [zip('link', 0o120777), zip('bad', 0o100644, 1)]) {
    writeFileSync(input, bytes);
    await expect(extractModelArchive(input, output, 'zip')).rejects.toThrow();
  }
  writeFileSync(input, archive);
  await expect(extractModelArchive(input, output, 'tar.gz', { maxBytes: 7 })).rejects.toThrow();
  await expect(extractModelArchive(input, output, 'tar.gz', { maxEntries: 1 })).rejects.toThrow();
  expect(readdirSync(root)).toEqual(['archive']);
});

it('可解开 ZIP 和 tar.bz2，忽略运行时不用的外部音素库', async () => {
  const input = join(root, 'archive');
  writeFileSync(input, zip('model/tokens.txt'));
  await extractModelArchive(input, join(root, 'zip'), 'zip');
  expect(readFileSync(join(root, 'zip/model/tokens.txt'), 'utf8')).toBe('test');
  const dir = fixture(join(root, 'data'), ['model.onnx', 'tokens.txt']);
  fixture(join(dir, 'espeak-ng-data'), ['data']);
  execFileSync('tar', ['-cjf', input, '-C', root, 'data'], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
  await extractModelArchive(input, join(root, 'tar'), 'tar.bz2');
  expect(readdirSync(join(root, 'tar/data')).sort()).toEqual(['model.onnx', 'tokens.txt']);
});

it.each([
  ['kokoro', ['model.onnx', 'voices.bin', 'tokens.txt', 'lexicon-zh.txt', 'number.fst']],
  ['sensevoice', ['model.int8.onnx', 'tokens.txt', 'silero_vad.onnx', 'punct.onnx']],
  ['paraformer', ['model.onnx', 'tokens.txt']],
  ['matcha', ['model-steps-3.onnx', 'vocos-16khz-univ.onnx', 'tokens.txt']],
  ['zipvoice', ['encoder.int8.onnx', 'decoder.int8.onnx', 'vocos_24khz.onnx', 'tokens.txt']],
] as const)('只读导入 %s，重新解析并移除登记，外部文件不变', async (architecture, files) => {
  const source = fixture(join(root, 'secret-' + architecture), [...files]);
  const model = await manager.importLocalDirectory(source);
  expect(model.architecture).toBe(architecture);
  const snapshot = LocalModelsSnapshotSchema.parse(await manager.snapshot());
  expect(JSON.stringify(snapshot)).not.toContain('secret-');
  expect(manager.resolveInstalledModel(model.id).settings.architecture).toBe(architecture);
  expect(readdirSync(library)).toEqual(['imported-models.json']);
  if (architecture === 'sensevoice')
    expect(manager.resolveInstalledModel(model.id).settings).toMatchObject({
      vadModel: join(source, 'silero_vad.onnx'),
      punctModel: join(source, 'punct.onnx'),
    });
  await manager.deleteModel(model.id);
  expect(manager.listInstalled()).toEqual([]);
  expect(readdirSync(source).sort()).toEqual([...files].sort());
});

it('解析 MLX 父目录的两个变体、音色与相邻元数据，绝不执行脚本或改写源目录', async () => {
  const source = fixture(join(root, 'private-tts'), ['tts_mcp_server.py']);
  fixture(join(source, 'voices'), ['private.wav']);
  for (const variant of ['base', 'custom-voice']) {
    const dir = fixture(join(source, 'runtime', variant), ['model.safetensors']);
    fixture(join(dir, 'speech_tokenizer'), ['model.safetensors']);
    writeFileSync(
      join(dir, 'config.json'),
      JSON.stringify({
        model_type: 'qwen3_tts',
        tts_model_type: variant === 'base' ? 'base' : 'custom_voice',
        talker_config: { spk_id: variant === 'base' ? {} : { aiden: 2861, dylan: 2878 } },
      }),
    );
  }
  const before = readdirSync(source, { recursive: true });
  const custom = await manager.importLocalDirectory(source, 'tts');
  expect(custom.speakers.map((s) => s.id)).toEqual(['aiden', 'dylan']);
  expect(manager.resolveInstalledModel(custom.id).settings).toMatchObject({
    variant: 'custom_voice',
    voiceFiles: [join(source, 'voices/private.wav')],
    serverPath: join(source, 'tts_mcp_server.py'),
  });
  expect(manager.listInstalled()).toHaveLength(2);
  const base = await manager.importLocalDirectory(join(source, 'runtime/base'));
  expect(base.supportsCloning).toBe(true);
  expect(manager.listInstalled()).toHaveLength(2);
  const snapshot = JSON.stringify(await manager.snapshot());
  expect(snapshot).not.toContain(source);
  expect(snapshot).not.toContain('private.wav');
  await manager.deleteModel(base.id);
  await manager.deleteModel(custom.id);
  expect(readdirSync(source, { recursive: true })).toEqual(before);
});

it('拒绝类型错误、未声明架构和导入后换成的链接', async () => {
  const source = fixture(join(root, 'unmarked'), ['tokens.txt', 'model.onnx']);
  expect(() => detectLocalModel(source)).toThrow();
  writeFileSync(join(source, 'config.json'), '{"model_type":"sense_voice"}');
  await expect(manager.importLocalDirectory(source, 'tts')).rejects.toThrow();
  const model = await manager.importLocalDirectory(source, 'asr');
  const weight = join(source, 'model.onnx');
  rmSync(weight);
  fixtureLink(join(source, 'tokens.txt'), weight);
  expect(() => manager.resolveInstalledModel(model.id)).toThrow('链接');
  await expect(manager.importLocalDirectory(source)).rejects.toThrow('链接');
  await expect(manager.deleteModel('../unmarked')).rejects.toThrow();
  await manager.deleteModel(model.id);
  expect(existsSync(weight)).toBe(true);
});

it('拒绝缓存目录替换成外部链接，下载和取消均不触及外部内容', async () => {
  downloader();
  const other = fixture(join(root, 'private'), ['model.tar.gz.part']);
  mkdirSync(library);
  fixtureLink(other, join(library, '.download-' + id), 'dir');
  await expect(manager.downloadModel(id)).rejects.toThrow();
  await expect(manager.cancelDownload(id)).rejects.toThrow();
  expect(readFileSync(join(other, 'model.tar.gz.part'), 'utf8')).toBe('test');
});

it('拒绝临时路径、嵌套与非空目标，迁移后导入路径不变，复检失败保留原库', async () => {
  downloader();
  fetchMock.mockResolvedValueOnce(new Response(archive)).mockResolvedValueOnce(new Response(vad));
  await manager.downloadModel(id);
  const source = fixture(join(root, 'sensevoice'), ['tokens.txt', 'model.onnx']);
  const imported = await manager.importLocalDirectory(source);
  const target = join(root, 'target');
  await expect(manager.migrateModelsDirectory(target)).rejects.toThrow('临时');
  // 只对本测试模拟“位于持久卷”，所有读写仍在自动清理的合成夹具内。
  vi.spyOn(projects, 'isTemporaryLocation').mockReturnValue(false);
  await expect(manager.migrateModelsDirectory(join(library, 'sub'))).rejects.toThrow('重叠');
  await expect(manager.migrateModelsDirectory(source)).rejects.toThrow('重叠');
  await expect(
    manager.migrateModelsDirectory(fixture(join(root, 'busy'), ['private'])),
  ).rejects.toThrow('空目录');
  mkdirSync(target);
  await manager.migrateModelsDirectory(target);
  expect(manager.modelsDirectory).toBe(target);
  expect(manager.resolveInstalledModel(imported.id).directory).toBe(source);
  expect(manager.resolveInstalledModel(id).settings).toMatchObject({
    vadModel: join(target, id, 'silero_vad.onnx'),
  });
  expect(existsSync(join(library, id, 'linetest-model.json'))).toBe(true);
  rmSync(join(target, id, 'paraformer-zh/model.int8.onnx'));
  const next = join(root, 'failed');
  await expect(manager.migrateModelsDirectory(next)).rejects.toThrow();
  expect(manager.modelsDirectory).toBe(target);
  expect(existsSync(next)).toBe(false);
  expect(existsSync(join(target, 'imported-models.json'))).toBe(true);
});

it('切到已有库仍拦截临时目录与重叠源，导入表损坏不影响已下载模型解析', async () => {
  downloader();
  fetchMock.mockResolvedValueOnce(new Response(archive)).mockResolvedValueOnce(new Response(vad));
  await manager.downloadModel(id);
  const source = fixture(join(root, 'sensevoice'), ['tokens.txt', 'model.onnx']);
  await manager.importLocalDirectory(source);
  await expect(
    manager.migrateModelsDirectory(join(root, 'tmp-existing'), { migrateExisting: false }),
  ).rejects.toThrow('临时');
  vi.spyOn(projects, 'isTemporaryLocation').mockReturnValue(false);
  await expect(manager.migrateModelsDirectory(source, { migrateExisting: false })).rejects.toThrow(
    '重叠',
  );
  // 损坏导入登记表后，已下载模型仍可正常解析供离线推理使用。
  writeFileSync(join(library, 'imported-models.json'), '{broken');
  expect(manager.resolveInstalledModel(id).settings).toMatchObject({
    architecture: 'paraformer',
  });
});
