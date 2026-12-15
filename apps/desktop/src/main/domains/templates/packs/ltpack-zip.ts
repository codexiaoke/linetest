import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';
import { SafeRelativeDirSchema } from '@linetest/contracts';

export const PACK_LIMIT = 16 * 1024 * 1024;
const entryLimit = 512 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const eocd = Buffer.from([0x50, 0x4b, 5, 6]);

function invalid(): never {
  throw new Error('模板包 ZIP 格式无效、条目不安全或超出限额');
}

function directory(bytes: Buffer) {
  if (bytes.length > PACK_LIMIT) invalid();
  const end = bytes.lastIndexOf(eocd);
  if (end < 0 || end + 22 > bytes.length) invalid();
  const count = bytes.readUInt16LE(end + 10);
  const offset = bytes.readUInt32LE(end + 16);
  if (
    !count ||
    count > 256 ||
    bytes.readUInt32LE(end + 4) ||
    count !== bytes.readUInt16LE(end + 8) ||
    offset + bytes.readUInt32LE(end + 12) !== end ||
    // 禁止 EOCD 注释，防止利用注释区隐藏第二个伪造 EOCD 造成系统解压工具与宿主解析分叉。
    bytes.readUInt16LE(end + 20) !== 0 ||
    end + 22 !== bytes.length
  )
    invalid();
  return { count, offset, end };
}

function checkedName(name: string, seen: Set<string>) {
  const path = name.replace(/\/$/, '');
  const parts = path.split('/');
  const key = path.normalize('NFC').toLowerCase();
  if (
    parts.length > 3 ||
    parts.some((part) => !SafeRelativeDirSchema.safeParse(part).success) ||
    seen.has(key)
  )
    invalid();
  seen.add(key);
}

// ZIP64、覆盖文件名和加密扩展会产生第二种解释，禁止交给解压器。
function checkExtra(extra: Buffer) {
  let i = 0;
  while (i < extra.length) {
    if (i + 4 > extra.length || [1, 0x7075, 0x9901].includes(extra.readUInt16LE(i))) invalid();
    i += 4 + extra.readUInt16LE(i + 2);
  }
  if (i !== extra.length) invalid();
}

function checkMode(header: Buffer, dir: boolean) {
  const attr = header.readUInt32LE(38);
  const mode = attr >>> 28;
  if ((mode !== 0 && mode !== (dir ? 4 : 8)) || (attr & 16 && !dir) || attr & 8) invalid();
}
function entryFields(header: Buffer, dir: boolean) {
  checkMode(header, dir);
  const flags = header.readUInt16LE(8);
  const method = header.readUInt16LE(10);
  if (
    flags & ~0x80e ||
    ![0, 8].includes(method) ||
    header.readUInt16LE(34) ||
    header.readUInt16LE(6) >= 45
  )
    invalid();
  const size = header.readUInt32LE(24);
  const packed = header.readUInt32LE(20);
  if (size > entryLimit || (dir && size !== 0) || (method === 0 && packed !== size)) invalid();
  return { flags, method, size, packed };
}

function centralEntry(bytes: Buffer, pos: number, boundary: number) {
  if (pos + 46 > boundary || bytes.readUInt32LE(pos) !== 0x02014b50) invalid();
  const header = bytes.subarray(pos, pos + 46);
  const length = header.readUInt16LE(28);
  const nameEnd = pos + 46 + length;
  const extraEnd = nameEnd + header.readUInt16LE(30);
  const next = extraEnd + header.readUInt16LE(32);
  if (!length || length > 1024 || next > boundary) invalid();
  checkExtra(bytes.subarray(nameEnd, extraEnd));
  const rawName = bytes.subarray(pos + 46, nameEnd);
  const name = decoder.decode(rawName);
  const dir = name.endsWith('/');
  const { flags, method, size, packed } = entryFields(header, dir);
  return {
    next,
    header,
    rawName,
    name,
    dir,
    flags,
    method,
    size,
    packed,
    start: header.readUInt32LE(42),
    checksum: header.readUInt32LE(16),
  };
}

type Entry = ReturnType<typeof centralEntry>;

function localEntry(bytes: Buffer, entry: Entry, boundary: number) {
  const { start, header, rawName, flags, packed } = entry;
  if (start + 30 > boundary || bytes.readUInt32LE(start) !== 0x04034b50) invalid();
  const local = bytes.subarray(start, start + 30);
  const endName = start + 30 + rawName.length;
  const offset = endName + local.readUInt16LE(28);
  const end = offset + packed;
  if (
    end > boundary ||
    !local.subarray(4, 14).equals(header.subarray(6, 16)) ||
    local.readUInt16LE(26) !== rawName.length ||
    !bytes.subarray(start + 30, endName).equals(rawName)
  )
    invalid();
  checkExtra(bytes.subarray(endName, offset));
  const expected = header.subarray(16, 28);
  const declared = local.subarray(14, 26);
  if (!declared.equals(expected) && (!(flags & 8) || declared.some((byte) => byte !== 0)))
    invalid();
  if (!(flags & 8)) return { offset, end };
  // 流式 ZIP 可省略描述符签名，但校验值和两种长度必须与中央目录逐字节一致。
  const descriptor = end + (bytes.readUInt32LE(end) === 0x08074b50 ? 4 : 0);
  if (descriptor + 12 > boundary || !bytes.subarray(descriptor, descriptor + 12).equals(expected))
    invalid();
  return { offset, end: descriptor + 12 };
}

function unpack(entry: Entry, packed: Buffer) {
  if (entry.method === 0) return packed;
  // 空文件也要验证 deflate 流，zlib 对 maxOutputLength 的最小合法值是 1。
  const result: unknown = inflateRawSync(packed, {
    maxOutputLength: Math.max(1, entry.size),
    info: true,
  });
  if (
    !result ||
    typeof result !== 'object' ||
    !('buffer' in result) ||
    !Buffer.isBuffer(result.buffer) ||
    !('engine' in result) ||
    !result.engine ||
    typeof result.engine !== 'object' ||
    !('bytesWritten' in result.engine) ||
    result.engine.bytesWritten !== packed.length
  )
    invalid();
  return result.buffer;
}

/** 先核对所有头、区间与总预算，禁止隐藏本地记录或复用重叠压缩区。只返回内存数据。 */
export function readLtpackZip(bytes: Buffer) {
  const { count, offset, end } = directory(bytes);
  const entries: Entry[] = [];
  const seen = new Set<string>();
  let pos = offset;
  let total = 0;
  for (let i = 0; i < count; i++) {
    const entry = centralEntry(bytes, pos, end);
    checkedName(entry.name, seen);
    pos = entry.next;
    total += entry.size;
    if (total > PACK_LIMIT) invalid();
    entries.push(entry);
  }
  if (pos !== end) invalid();
  const files = new Map<string, Buffer>();
  let start = 0;
  for (const entry of entries.sort((a, b) => a.start - b.start)) {
    if (entry.start !== start) invalid();
    const local = localEntry(bytes, entry, offset);
    start = local.end;
    const data = unpack(entry, bytes.subarray(local.offset, local.offset + entry.packed));
    if (data.length !== entry.size || crc32(data) !== entry.checksum) invalid();
    files.set(entry.name, data);
  }
  if (start !== offset) invalid();
  return files;
}

/** 写出标准 UTF-8 单卷 ZIP，不复制宿主路径、权限、时间戳和扩展字段。 */
export function writeLtpackZip(files: ReadonlyMap<string, Buffer>) {
  if (!files.size || files.size > 256) invalid();
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  const seen = new Set<string>();
  let offset = 0;
  let total = 0;
  for (const [name, data] of files) {
    checkedName(name, seen);
    const raw = Buffer.from(name);
    total += data.length;
    if (raw.length > 1024 || data.length > entryLimit || total > PACK_LIMIT) invalid();
    const deflated = deflateRawSync(data, { level: 6 });
    const packed = deflated.length < data.length ? deflated : data;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt16LE(packed === data ? 0 : 8, 8);
    header.writeUInt16LE(33, 12);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(packed.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(raw.length, 26);
    const index = Buffer.alloc(46);
    index.writeUInt32LE(0x02014b50);
    index.writeUInt16LE(20, 4);
    header.copy(index, 6, 4);
    index.writeUInt32LE(offset, 42);
    local.push(header, raw, packed);
    central.push(index, raw);
    offset += header.length + raw.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  eocd.copy(end);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  if (offset + directory.length + 22 > PACK_LIMIT) invalid();
  return Buffer.concat([...local, directory, end]);
}
