import { readFileSync } from 'node:fs';

function readSections(view, offset, count, length) {
  if (offset + count * 40 > length) throw new Error('无效的 PE 文件：节表越界');
  const sections = [];
  for (let i = 0; i < count; i += 1) {
    const off = offset + i * 40;
    sections.push({
      virtualSize: view.getUint32(off + 8, true),
      virtualAddress: view.getUint32(off + 12, true),
      sizeOfRawData: view.getUint32(off + 16, true),
      pointerToRawData: view.getUint32(off + 20, true),
    });
  }
  return sections;
}

function parsePeHeader(view, length) {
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
  if (magic !== 0x10b && magic !== 0x20b) {
    throw new Error(`不支持的 PE Optional Header 魔数：0x${magic.toString(16)}`);
  }
  if (magic === 0x20b && sizeOfOptionalHeader < 112) {
    throw new Error('无效的 PE32+ 文件：Optional Header 长度不足');
  }
  const numRvaOffset = optionalHeaderOffset + (magic === 0x10b ? 92 : 108);
  const dataDirOffset = numRvaOffset + 4;
  const sections = readSections(
    view,
    optionalHeaderOffset + sizeOfOptionalHeader,
    numberOfSections,
    length,
  );
  return {
    numberOfRvaAndSizes: view.getUint32(numRvaOffset, true),
    dataDirOffset,
    optionalEnd: optionalHeaderOffset + sizeOfOptionalHeader,
    sections,
  };
}

function rvaToOffset(sections, rva, length) {
  for (const sec of sections) {
    const span = Math.max(sec.virtualSize, sec.sizeOfRawData);
    if (rva >= sec.virtualAddress && rva < sec.virtualAddress + span) {
      const fileOffset = sec.pointerToRawData + (rva - sec.virtualAddress);
      if (fileOffset < length) return fileOffset;
    }
  }
  return -1;
}

function readAsciiCString(buffer, offset) {
  const length = buffer.byteLength;
  if (offset < 0 || offset >= length) return '';
  const maxEnd = Math.min(length, offset + 512);
  let end = offset;
  while (end < maxEnd && buffer[end] !== 0) end += 1;
  if (end >= maxEnd && buffer[end] !== 0) {
    throw new Error('无效的 PE 导入表：DLL 名称未以 NUL 结尾');
  }
  let result = '';
  for (let i = offset; i < end; i += 1) result += String.fromCharCode(buffer[i]);
  return result;
}

function collectStandardImports(ctx, header) {
  const { view, buffer, length, recordDll } = ctx;
  if (header.numberOfRvaAndSizes <= 1 || header.dataDirOffset + 16 > header.optionalEnd) return;
  const importRva = view.getUint32(header.dataDirOffset + 8, true);
  if (importRva === 0) return;
  const baseOffset = rvaToOffset(header.sections, importRva, length);
  if (baseOffset < 0) {
    throw new Error(`无效的 PE 导入表：无法映射导入目录 RVA 0x${importRva.toString(16)}`);
  }
  for (let i = 0; i < 4096; i += 1) {
    const entry = baseOffset + i * 20;
    if (entry + 20 > length) break;
    const fields = [0, 4, 8, 12, 16].map((delta) => view.getUint32(entry + delta, true));
    if (fields.every((value) => value === 0)) break;
    const nameRva = fields[3];
    if (nameRva === 0) continue;
    const nameOffset = rvaToOffset(header.sections, nameRva, length);
    if (nameOffset < 0) {
      throw new Error(`无效的 PE 导入表：无法映射 DLL 名称 RVA 0x${nameRva.toString(16)}`);
    }
    recordDll(readAsciiCString(buffer, nameOffset));
  }
}

function collectDelayImports(ctx, header) {
  const { view, buffer, length, recordDll } = ctx;
  if (header.numberOfRvaAndSizes <= 13 || header.dataDirOffset + 14 * 8 > header.optionalEnd) {
    return;
  }
  const delayRva = view.getUint32(header.dataDirOffset + 13 * 8, true);
  if (delayRva === 0) return;
  const baseOffset = rvaToOffset(header.sections, delayRva, length);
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
    if ((attrs & 1) === 0) continue;
    const nameOffset = rvaToOffset(header.sections, nameAddr, length);
    if (nameOffset < 0) {
      throw new Error(`无效的 PE 延迟导入表：无法映射 DLL 名称 RVA 0x${nameAddr.toString(16)}`);
    }
    recordDll(readAsciiCString(buffer, nameOffset));
  }
}

/**
 * 纯 JS 解析 Windows PE32 / PE32+ 可执行文件的导入表（及延迟导入表），返回去重后的 DLL 名称列表。
 * 遇到截断、非法签名或越界 RVA 时直接抛错，避免把损坏二进制误判为“零外部依赖”。
 */
export function parsePeImportDlls(bytes) {
  const buffer = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const length = buffer.byteLength;
  const view = new DataView(buffer.buffer, buffer.byteOffset, length);
  const header = parsePeHeader(view, length);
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
  const ctx = { view, buffer, length, recordDll };
  collectStandardImports(ctx, header);
  collectDelayImports(ctx, header);
  return dlls;
}

/** 读取 Windows PE 二进制的导入 DLL 名称列表。 */
export function readPeImportDlls(binaryPath) {
  return parsePeImportDlls(readFileSync(binaryPath));
}
