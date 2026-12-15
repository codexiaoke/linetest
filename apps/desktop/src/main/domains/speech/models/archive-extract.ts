import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream, lstatSync } from 'node:fs';
import { mkdir, mkdtemp, open, rename, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32, createGunzip, createInflateRaw } from 'node:zlib';
import type { LocalModelArchiveFormat } from '@linetest/contracts';
import { listTar, listZip, validateEntries, type ArchiveEntry } from './archive-index.js';

type Format = Exclude<LocalModelArchiveFormat, 'none'>;
interface Limits {
  maxEntries?: number;
  maxBytes?: number;
  signal?: AbortSignal;
}

// 即使中央目录伪造了原始大小，写入量也绝不超过事先核准的预算。
function bounded(limit: number, entry?: ArchiveEntry) {
  let total = 0;
  let checksum = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      total += chunk.length;
      if (total > limit) return done(new Error('模型解压超出上限'));
      if (entry?.checksum !== undefined) checksum = crc32(chunk, checksum);
      done(null, chunk);
    },
    flush(done) {
      const invalid =
        entry &&
        (total !== entry.size || (entry.checksum !== undefined && entry.checksum !== checksum));
      done(invalid ? new Error('模型解压校验失败') : null);
    },
  });
}

async function expandTar(source: string, path: string, format: Format, limits: Required<Limits>) {
  // 先生成受限的单个 tar 数据流，归档条目尚未接触文件系统。
  const cap = bounded(limits.maxBytes + limits.maxEntries * 1024 + 10240);
  const output = createWriteStream(path, { flags: 'wx', mode: 0o600 });
  const { signal } = limits;
  if (format === 'tar.gz') {
    await pipeline(createReadStream(source), createGunzip(), cap, output, { signal });
    return;
  }
  // Windows 自带的 libarchive 可将 bzip2 归档转写为 tar 流，不使用 -x 或 shell。
  const windows = process.platform === 'win32';
  const bin = windows
    ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
    : '/usr/bin/bzip2';
  const args = windows ? ['-cf', '-', '--format=ustar', '@' + source] : ['-dc', '--', source];
  const child = spawn(bin, args, {
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
    env: { SystemRoot: process.env.SystemRoot },
  });
  const status = new Promise<number | null>((resolve) => {
    child.once('error', () => resolve(null));
    child.once('close', resolve);
  });
  try {
    await pipeline(child.stdout, cap, output, { signal });
    if ((await status) !== 0) throw new Error('模型压缩包损坏或系统解压工具不可用');
  } finally {
    child.kill('SIGKILL');
    await status;
  }
}

/** 所有条目共用已校验的同一文件句柄。按位置读块，避免每个流都挂一个直到整包关闭的监听器。 */
async function* entryBytes(file: FileHandle, entry: ArchiveEntry) {
  let offset = entry.offset;
  const end = entry.offset + entry.packed;
  while (offset < end) {
    const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, end - offset));
    const { bytesRead } = await file.read(chunk, 0, chunk.length, offset);
    if (!bytesRead) throw new Error('模型文件已截断');
    offset += bytesRead;
    yield chunk.subarray(0, bytesRead);
  }
}

async function extractEntry(
  file: FileHandle,
  root: string,
  entry: ArchiveEntry,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  // 零 GPL 工作器只用词典，跳过上游通用包内的外部音素库数据。
  if (!entry.name || entry.name.split('/').includes('espeak-ng-data')) return;
  const path = join(root, entry.name);
  await mkdir(entry.directory ? path : dirname(path), { recursive: true });
  if (entry.directory) return;
  const options = { flags: 'wx', mode: 0o600 };
  if (!entry.packed) {
    if (entry.size || entry.checksum) throw new Error('模型文件已截断');
    return writeFile(path, '', { flag: 'wx', mode: 0o600 });
  }
  const input = entryBytes(file, entry);
  const check = bounded(entry.size, entry);
  const output = createWriteStream(path, options);
  if (entry.deflated) await pipeline(input, createInflateRaw(), check, output, { signal });
  else await pipeline(input, check, output, { signal });
}

/** 解压到同级私有目录，所有名称、类型和总量均通过预检后才可创建条目。 */
export async function extractModelArchive(
  source: string,
  destination: string,
  format: Format,
  options: Limits = {},
) {
  const limits = {
    maxEntries: options.maxEntries ?? 20_000,
    maxBytes: options.maxBytes ?? 6 * 1024 ** 3,
    signal: options.signal ?? new AbortController().signal,
  };
  if (lstatSync(destination, { throwIfNoEntry: false })) throw new Error('模型解包目录已存在');
  const temp = await mkdtemp(join(dirname(destination), '.extract-'));
  const staging = join(temp, 'files');
  try {
    const archive = format === 'zip' ? source : join(temp, 'archive.tar');
    if (format !== 'zip') await expandTar(source, archive, format, limits);
    const file = await open(archive, 'r');
    try {
      const list = format === 'zip' ? listZip : listTar;
      const entries = await list(file, limits.maxEntries);
      validateEntries(entries, limits.maxBytes);
      await mkdir(staging);
      for (const entry of entries) await extractEntry(file, staging, entry, limits.signal);
    } finally {
      await file.close();
    }
    limits.signal.throwIfAborted();
    await rename(staging, destination);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
