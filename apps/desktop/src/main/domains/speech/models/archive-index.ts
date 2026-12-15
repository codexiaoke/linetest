import type { FileHandle } from 'node:fs/promises';
import { SafeRelativeDirSchema } from '@linetest/contracts';

/** 只把已经核验的普通文件区间交给写入端，解压器没有选择落盘路径的权限。 */
export interface ArchiveEntry {
  name: string;
  directory: boolean;
  offset: number;
  size: number;
  packed: number;
  deflated?: boolean;
  checksum?: number;
}

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
function invalid(): never {
  throw new Error('模型压缩包格式无效或含不安全条目');
}

/** 短读、非法 UTF-8 和截断一律失败，不能把缺少的字节当作零填充。 */
async function read(file: FileHandle, offset: number, length: number) {
  const buf = Buffer.alloc(length);
  const { bytesRead } = await file.read(buf, 0, length, offset);
  if (bytesRead !== length) invalid();
  return buf;
}

function tarString(buf: Buffer) {
  const nul = buf.indexOf(0);
  if (nul < 0) return decoder.decode(buf);
  if (buf.subarray(nul).some((byte) => byte !== 0)) invalid();
  return decoder.decode(buf.subarray(0, nul));
}

function octal(buf: Buffer) {
  const value = buf
    .toString('latin1')
    .replace(/[\0 ]+$/, '')
    .trim();
  if (!/^[0-7]+$/.test(value)) invalid();
  return Number.parseInt(value, 8);
}

function tarHeader(header: Buffer) {
  const sum = octal(header.subarray(148, 156));
  header.fill(32, 148, 156);
  if (header.reduce((a, b) => a + b, 0) !== sum) invalid();
  const prefix = header[262] === 0 ? tarString(header.subarray(345, 500)) : '';
  const name = tarString(header.subarray(0, 100));
  const size = octal(header.subarray(124, 136));
  if (header.subarray(157, 257).some((byte) => byte !== 0)) invalid();
  return { name: prefix ? prefix + '/' + name : name, size, type: header[156] };
}

// 仅接受不改变文件布局的 PAX 元数据与长路径。稀疏文件、覆盖长度及链接扩展均拒绝。
function paxName(bytes: Buffer) {
  let start = 0;
  let path: string | undefined;
  while (start < bytes.length) {
    const space = bytes.indexOf(32, start);
    const length = Number(bytes.toString('ascii', start, space));
    const end = start + length;
    if (space < start || !Number.isSafeInteger(length) || end <= space || bytes[end - 1] !== 10)
      invalid();
    // macOS 扩展属性可包含任意二进制内容，安全跳过，决不恢复属性或权限。
    const record = bytes.subarray(space + 1, end - 1);
    start = end;
    if (/^(LIBARCHIVE|SCHILY)\.xattr\./.test(record.toString('latin1', 0, 20))) continue;
    const item = decoder.decode(record);
    if (item.startsWith('path=')) path = item.slice(5);
    else if (
      !/^(mtime|atime|ctime|uid|gid|uname|gname|SCHILY\.fflags|LIBARCHIVE\.creationtime)=/.test(
        item,
      )
    )
      invalid();
  }
  return path;
}

// 结束块之后只允许有限的零填充，避免对伪造的大段空白逐块发起磁盘读取。
async function checkPadding(file: FileHandle, offset: number, padding: number) {
  if (padding > 1024 * 1024 || (await read(file, offset, padding)).some((byte) => byte !== 0))
    invalid();
}

/** tar 链接、设备及未支持的类型在提取任何文件前即被拒绝。 */
export async function listTar(file: FileHandle, limit: number) {
  const entries: ArchiveEntry[] = [];
  const length = (await file.stat()).size;
  let offset = 0;
  let nextName: string | undefined;
  for (let count = 0; offset < length; count++) {
    const header = await read(file, offset, 512);
    offset += 512;
    if (header.every((byte) => byte === 0)) {
      await checkPadding(file, offset, length - offset);
      break;
    }
    if (count >= limit) invalid();
    const { name, size, type } = tarHeader(header);
    const start = offset;
    offset += Math.ceil(size / 512) * 512;
    if (offset > length) invalid();
    if (type === 76 || type === 120) {
      if (size > 16384 || nextName !== undefined) invalid();
      const bytes = await read(file, start, size);
      nextName = type === 76 ? tarString(bytes) : paxName(bytes);
      continue;
    }
    if (type !== 0 && type !== 48 && type !== 53) invalid();
    entries.push({
      name: nextName ?? name,
      directory: type === 53,
      size,
      packed: size,
      offset: start,
    });
    nextName = undefined;
  }
  if (nextName !== undefined) invalid();
  return entries;
}

async function zipDirectory(file: FileHandle) {
  const size = (await file.stat()).size;
  const length = Math.min(size, 65557);
  const tail = await read(file, size - length, length);
  const start = tail.lastIndexOf(Buffer.from([80, 75, 5, 6]));
  if (start < 0 || start + 22 > length) invalid();
  const end = tail.subarray(start);
  const count = end.readUInt16LE(10);
  const offset = end.readUInt32LE(16);
  const boundary = size - end.length;
  if (
    end.readUInt32LE(4) ||
    count !== end.readUInt16LE(8) ||
    offset + end.readUInt32LE(12) !== boundary ||
    end.length !== 22 + end.readUInt16LE(20)
  )
    invalid();
  return { count, offset, boundary };
}

/** 中央目录与本地头必须指向同一条目，不接受加密、多卷、ZIP64 或 Unix 特殊文件。 */
async function zipEntry(file: FileHandle, header: Buffer, rawName: Buffer) {
  const name = decoder.decode(rawName);
  const mode = header.readUInt32LE(38) >>> 28;
  const directory = name.endsWith('/');
  if (mode !== 0 && mode !== (directory ? 4 : 8)) invalid();
  const method = header.readUInt16LE(10);
  const flags = header.readUInt16LE(8);
  if ((method !== 0 && method !== 8) || flags & ~0x80e || header.readUInt16LE(34)) invalid();
  const start = header.readUInt32LE(42);
  const local = await read(file, start, 30);
  if (
    local.readUInt32LE(0) !== 0x04034b50 ||
    local.readUInt16LE(6) !== flags ||
    local.readUInt16LE(8) !== method ||
    local.readUInt16LE(26) !== rawName.length
  )
    invalid();
  if (!(await read(file, start + 30, rawName.length)).equals(rawName)) invalid();
  const offset = start + 30 + rawName.length + local.readUInt16LE(28);
  const size = header.readUInt32LE(24);
  const packed = header.readUInt32LE(20);
  if (method === 0 && size !== packed) invalid();
  return {
    name,
    directory,
    offset,
    size,
    packed,
    deflated: method === 8,
    checksum: header.readUInt32LE(16),
  };
}

export async function listZip(file: FileHandle, limit: number) {
  const { count, offset, boundary } = await zipDirectory(file);
  if (count > limit) invalid();
  const entries: ArchiveEntry[] = [];
  let position = offset;
  for (let index = 0; index < count; index++) {
    const header = await read(file, position, 46);
    if (header.readUInt32LE(0) !== 0x02014b50) invalid();
    const nameLength = header.readUInt16LE(28);
    if (!nameLength || nameLength > 4096) invalid();
    const name = await read(file, position + 46, nameLength);
    const entry = await zipEntry(file, header, name);
    if (entry.offset + entry.packed > offset) invalid();
    entries.push(entry);
    position += 46 + name.length + header.readUInt16LE(30) + header.readUInt16LE(32);
  }
  if (position !== boundary) invalid();
  return entries;
}

/** 同时按 Windows 和 POSIX 规则拒绝盘符、设备名、反斜线、穿越与大小写冲突。 */
export function validateEntries(entries: ArchiveEntry[], maxBytes: number) {
  const names = new Set<string>();
  let total = 0;
  if (!entries.length) invalid();
  for (const entry of entries) {
    total += entry.size;
    if (total > maxBytes || (entry.directory && entry.size !== 0)) invalid();
    const name = entry.name.replace(/^(\.\/)+/, '').replace(/\/$/, '');
    if (entry.directory && (name === '.' || entry.name === './')) {
      entry.name = '';
      continue;
    }
    const parts = name.split('/');
    if (parts.length > 48 || parts.some((p) => !SafeRelativeDirSchema.safeParse(p).success))
      invalid();
    const key = name.normalize('NFC').toLowerCase();
    if (names.has(key)) invalid();
    names.add(key);
    entry.name = name;
  }
}
