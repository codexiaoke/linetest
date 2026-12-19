import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  type BigIntStats,
} from 'node:fs';
import { dirname } from 'node:path';

export const MAX_SKILL_FILE_BYTES = 256 * 1024;
export const MAX_SKILL_CHARACTERS = 40_000;

// macOS 的 O_NOFOLLOW_ANY 来自 SDK，内核会一并拒绝祖先目录中的软链接。
export const NO_FOLLOW = process.platform === 'darwin' ? 0x20000000 : constants.O_NOFOLLOW;

export class SkillFileError extends Error {}

export interface ParsedSkill {
  description: string;
  markdown: string;
  referencesDir?: string;
}

export function assertRealPath(path: string): void {
  // 路径由固定目录与枚举到的单个文件名组成，真实路径必须与预期绝对路径相同。
  if (realpathSync.native(path) !== path) throw new SkillFileError('路径包含软链接或越界');
}

export function readDirectoryIdentity(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  if (!stat) return undefined;
  if (stat.isSymbolicLink()) throw new SkillFileError('目录不能是软链接');
  if (!stat.isDirectory()) throw new SkillFileError('不是普通目录');
  assertRealPath(path);
  return stat;
}

export function ensureDirectory(path: string): void {
  if (readDirectoryIdentity(path)) return;
  ensureDirectory(dirname(path));
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
  }
  if (!readDirectoryIdentity(path)) throw new SkillFileError('无法创建技能目录');
}

function readAllFdBytes(fd: number, expectedBytes: number, capped: boolean): Buffer {
  const bytes = Buffer.alloc(capped ? MAX_SKILL_FILE_BYTES : expectedBytes + 1);
  let size = 0;
  while (size < bytes.length) {
    const read = readSync(fd, bytes, size, bytes.length - size, null);
    if (!read) break;
    size += read;
  }
  if (size !== Math.min(expectedBytes, MAX_SKILL_FILE_BYTES)) {
    throw new SkillFileError('读取期间文件已变化，请重新加载');
  }
  return bytes.subarray(0, size);
}

function assertStableFileIdentity(
  path: string,
  before: BigIntStats,
  opened: BigIntStats,
  allowTruncation: boolean,
) {
  if (
    opened.dev !== before.dev ||
    opened.ino !== before.ino ||
    !opened.isFile() ||
    opened.nlink !== 1n
  ) {
    throw new SkillFileError('读取期间文件已变化，请重新加载');
  }
  assertRealPath(path);
  if (!allowTruncation && opened.size > BigInt(MAX_SKILL_FILE_BYTES)) {
    throw new SkillFileError('文件超过 256 KiB');
  }
}

/** 同一套真实路径、文件身份及体积检查也用于创作模板的小封面。 */
export function readSkillBytes(path: string, allowTruncation = false) {
  const before = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  if (!before) return undefined;
  if (before.isSymbolicLink()) throw new SkillFileError('文件不能是软链接');
  if (!before.isFile() || before.nlink !== 1n) throw new SkillFileError('只允许独立普通文件');
  if (!allowTruncation && before.size > BigInt(MAX_SKILL_FILE_BYTES))
    throw new SkillFileError('文件超过 256 KiB');
  assertRealPath(path);

  const fd = openSync(path, constants.O_RDONLY | NO_FOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd, { bigint: true });
    assertStableFileIdentity(path, before, opened, allowTruncation);
    const capped = opened.size > BigInt(MAX_SKILL_FILE_BYTES);
    const chunk = readAllFdBytes(fd, Number(opened.size), capped);
    if (fstatSync(fd, { bigint: true }).size !== opened.size) {
      throw new SkillFileError('读取期间文件已变化，请重新加载');
    }
    return { chunk, capped };
  } finally {
    // 无论大小、路径或编码校验是否通过，都释放本次读取的独立句柄。
    closeSync(fd);
  }
}

export function readMarkdown(path: string, allowTruncation = false): string | undefined {
  const data = readSkillBytes(path, allowTruncation);
  if (!data) return undefined;
  const { chunk, capped } = data;
  const markdown = new TextDecoder('utf-8', { fatal: true })
    .decode(chunk, { stream: capped })
    .trim();
  if (!markdown || markdown.includes('\0')) throw new SkillFileError('Markdown 内容为空或无效');
  return capped ? markdown + '\n（已截断）' : markdown;
}

export function truncateSkillText(text: string) {
  const chars = Array.from(text);
  return chars.length > MAX_SKILL_CHARACTERS
    ? chars.slice(0, MAX_SKILL_CHARACTERS).join('') + '\n（已截断）'
    : text;
}

function unquoteFrontmatterValue(raw: string): string {
  if (raw.startsWith('"')) {
    try {
      return JSON.parse(raw) as string;
    } catch {
      throw new SkillFileError('frontmatter 引号格式错误');
    }
  }
  if (raw.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/u.test(raw)) throw new SkillFileError('frontmatter 引号格式错误');
    return raw.slice(1, -1).replaceAll("''", "'");
  }
  if (/^[{}[\]&*!]|:\s/u.test(raw)) throw new SkillFileError('frontmatter 需要文本值');
  return raw;
}

function collectContinuationLines(lines: readonly string[], startIndex: number) {
  const continuation: string[] = [];
  let cursor = startIndex;
  while (cursor + 1 < lines.length && /^\s/u.test(lines[cursor + 1] ?? '')) {
    cursor += 1;
    continuation.push(lines[cursor]?.trim() ?? '');
  }
  return { continuation, nextIndex: cursor };
}

function combineFieldValue(raw: string, continuation: readonly string[]): string {
  if (/^[>|][-+]?$/u.test(raw)) return continuation.join(' ');
  return continuation.length ? [raw, ...continuation].join(' ') : raw;
}

function parseFrontmatterFields(body: string, extra: readonly string[]): Map<string, string> {
  const fields = new Map<string, string>();
  const lines = body.split(/\r?\n/u);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const field = /^([\w-]+):(?:\s+(.*))?$/u.exec(line);
    if (!field?.[1] || fields.has(field[1])) throw new SkillFileError('frontmatter 字段格式错误');
    const { continuation, nextIndex } = collectContinuationLines(lines, i);
    i = nextIndex;
    if (!['name', 'description', ...extra].includes(field[1])) continue;
    const combined = combineFieldValue(field[2]?.trim() ?? '', continuation);
    fields.set(field[1], unquoteFrontmatterValue(combined).trim());
  }
  return fields;
}

export function parseSkill(markdown: string, directory: string): ParsedSkill {
  const { description, markdown: body } = parseSkillDocument(markdown, directory, []);
  return { description, markdown: body };
}

/** 扩展字段由调用者逐个声明，创作模板元数据不能改变全局技能的解析规则。 */
export function parseSkillDocument(markdown: string, directory: string, extra: readonly string[]) {
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(markdown);
  if (!header) throw new SkillFileError('缺少有效的 frontmatter');
  const fields = parseFrontmatterFields(header[1] ?? '', extra);
  const description = fields.get('description');
  if (fields.get('name') !== directory || !description) {
    throw new SkillFileError('frontmatter 需要与目录同名的 name 和有效 description');
  }
  return {
    fields,
    description,
    markdown: truncateSkillText(markdown.slice(header[0].length).trim()),
  };
}
