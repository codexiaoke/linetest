import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { importTemplatePack } from '../../index.js';
import { readLtpackZip, writeLtpackZip } from '../ltpack-zip.js';

// 同时断言 ZIP 层独立拒绝，避免后续清单校验掩盖了格式检查的遗漏。
async function refuse(bytes: Buffer) {
  expect(() => readLtpackZip(bytes)).toThrow();
  const configDir = mkdtempSync(join(tmpdir(), 'linetest-zip-'));
  try {
    const packFilePath = join(configDir, 'bad.ltpack');
    writeFileSync(packFilePath, bytes);
    await expect(importTemplatePack({ configDir, packFilePath })).rejects.toThrow();
    expect(existsSync(join(configDir, 'templates'))).toBe(false);
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
}

function zip(name = 'pack.json') {
  const bytes = writeLtpackZip(new Map([[name, Buffer.alloc(512 * 1024, 65)]]));
  const end = bytes.length - 22;
  const central = bytes.readUInt32LE(end + 16);
  return { bytes, central, end };
}

it.each([
  '../../evil.json',
  'components/a/../../../etc/passwd',
  'components\\a\\scene.ts',
  '/absolute',
  'C:/temp',
  'aux.txt',
  'components/./scene.ts',
  'components//scene.ts',
  'components/a/sub/scene.ts',
  'components/a/.hidden',
])('拦截 ZIP 路径 %s', async (path) => {
  const { bytes, central } = zip('x'.repeat(Buffer.byteLength(path)));
  bytes.write(path, 30);
  bytes.write(path, central + 46);
  await refuse(bytes);
});

it.each([0o120000, 0o010000, 0o020000, 0o060000, 0o140000])(
  '拒绝软链、管道和设备模式 %i',
  async (mode) => {
    const { bytes, central } = zip();
    bytes.writeUInt32LE(mode * 65536, central + 38);
    await refuse(bytes);
  },
);

it('同时伪造本地头与中央目录的长度、CRC、加密或数据描述符仍拒绝', async () => {
  for (const [local, index, value] of [
    [22, 24, 1],
    [22, 24, 512 * 1024 + 1],
    [14, 16, 0],
    [6, 8, 0x0801],
    [6, 8, 0x0808],
    [8, 10, 12],
  ] as const) {
    const { bytes, central } = zip();
    if (local === 6 || local === 8) {
      bytes.writeUInt16LE(value, local);
      bytes.writeUInt16LE(value, central + index);
    } else {
      bytes.writeUInt32LE(value, local);
      bytes.writeUInt32LE(value, central + index);
    }
    await refuse(bytes);
  }
});

it('拒绝双头冲突、非法 UTF-8、多卷、ZIP64、截断和额外尾部', async () => {
  const { bytes, central, end } = zip();
  for (const pos of [6, 8, 14, 22, 30, central + 34, end + 4, end + 8]) {
    const bad = Buffer.from(bytes);
    bad.writeUInt8(bad.readUInt8(pos) ^ 1, pos);
    await refuse(bad);
  }
  await refuse(bytes.subarray(0, -1));
  await refuse(Buffer.concat([bytes, Buffer.alloc(1)]));
  const invalidName = Buffer.from(bytes);
  invalidName[30] = invalidName[central + 46] = 255;
  await refuse(invalidName);
  bytes.writeUInt16LE(45, 4);
  bytes.writeUInt16LE(45, central + 6);
  await refuse(bytes);
});

it('拒绝 NFC 或大小写归一后重名', async () => {
  for (const [name, conflict] of [
    ['é', 'e\u0301'],
    ['scene.ts', 'SCENE.TS'],
  ] as const) {
    const before = 'z'.repeat(Buffer.byteLength(conflict));
    const bytes = writeLtpackZip(
      new Map([
        [name, Buffer.from('a')],
        [before, Buffer.from('b')],
      ]),
    );
    bytes.write(conflict, bytes.indexOf(before));
    bytes.write(conflict, bytes.lastIndexOf(before));
    await refuse(bytes);
  }
});

it('条目数和总解压尺寸都在解压前受限', async () => {
  const { bytes, end } = zip();
  bytes.writeUInt16LE(257, end + 8);
  bytes.writeUInt16LE(257, end + 10);
  await refuse(bytes);
  const data = Buffer.alloc(4096);
  const many = writeLtpackZip(new Map(Array.from({ length: 33 }, (_, i) => [String(i), data])));
  let pos = many.readUInt32LE(many.length - 6);
  for (let i = 0; i < 33; i++) {
    many.writeUInt32LE(512 * 1024, pos + 24);
    many.writeUInt32LE(512 * 1024, many.readUInt32LE(pos + 42) + 22);
    pos += 46 + many.readUInt16LE(pos + 28);
  }
  await refuse(many);
});

it('写出 UTF-8 标志、标准 IEEE CRC32、Store 和 Deflate，文件字节原样读回', () => {
  const files = new Map([
    ['数字.txt', Buffer.from('123456789')],
    ['more.txt', Buffer.alloc(2048, 32)],
  ]);
  const bytes = writeLtpackZip(files);
  expect(bytes.readUInt16LE(6)).toBe(0x0800);
  expect(bytes.readUInt16LE(8)).toBe(0);
  expect(bytes.readUInt32LE(14)).toBe(0xcbf43926);
  expect(bytes.readUInt16LE(30 + Buffer.byteLength('数字.txt') + 9 + 8)).toBe(8);
  expect(readLtpackZip(bytes)).toEqual(files);
});

it('拒绝携带非空 EOCD 注释的 ZIP 以防止注释区藏匿伪造 EOCD 造成双重解释', async () => {
  const { bytes, end } = zip();
  const comment = Buffer.from('trailing comment');
  const withComment = Buffer.concat([bytes, comment]);
  withComment.writeUInt16LE(comment.length, end + 20);
  await refuse(withComment);
});
