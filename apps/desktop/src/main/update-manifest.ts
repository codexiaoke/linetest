/** 通用 macOS 更新源中用于版本展示和下载的字段。 */
export interface MacUpdateManifest {
  version: string;
  paths: string[];
  publishedAt?: string;
  releaseNotes?: string;
}

const ENTRY = /^([\w-]+):(?:[ ]+(.*))?$/u;
const INVALID_MANIFEST = '更新清单格式无效';
const MAX_NOTES_LENGTH = 8192;
const MAX_FILES = 64;

function readScalar(raw: string): string {
  const value = raw.trim();
  const doubleQuoted = /^("(?:[^"\\]|\\.)*")(?: +#.*)?$/u.exec(value)?.[1];
  if (doubleQuoted !== undefined) {
    const decoded: unknown = JSON.parse(doubleQuoted);
    if (typeof decoded === 'string') return decoded;
  }
  const singleQuoted = /^'((?:[^']|'')*)'(?: +#.*)?$/u.exec(value)?.[1];
  if (singleQuoted !== undefined) return singleQuoted.replaceAll("''", "'");
  const commentIndex = value.startsWith('#') ? 0 : value.indexOf(' #');
  const plain = (commentIndex < 0 ? value : value.slice(0, commentIndex)).trimEnd();
  if (/^[[\]{}"'&*!>|%@`]|^[-?](?:\s|$)|:\s|:$/u.test(plain)) {
    throw new Error(INVALID_MANIFEST);
  }
  if (/^(?:null|~)$/iu.test(plain)) return '';
  return plain;
}

function readEntry(line: string): [string, string] {
  const match = ENTRY.exec(line.trimEnd());
  const key = match?.[1];
  if (!key) throw new Error(INVALID_MANIFEST);
  return [key, match[2] ?? ''];
}

function readFilePaths(lines: readonly string[]): string[] {
  const paths: string[] = [];
  let item: Map<string, string> | undefined;
  let indent: number | undefined;
  for (const line of lines) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const entry = /^( *)- (.*)$/u.exec(line);
    const prefix = entry?.[1];
    let field = entry?.[2];
    if (prefix !== undefined) {
      indent ??= prefix.length;
      if (indent !== prefix.length || (item && !item.get('url')) || paths.length === MAX_FILES) {
        throw new Error(INVALID_MANIFEST);
      }
      item = new Map();
    } else if (indent !== undefined && line.match(/^ */u)?.[0].length === indent + 2) {
      field = line.trimStart();
    }
    if (!item || field === undefined) throw new Error(INVALID_MANIFEST);
    const [key, rawValue] = readEntry(field);
    if (item.has(key)) throw new Error(INVALID_MANIFEST);
    const value = readScalar(rawValue);
    item.set(key, value);
    if (key === 'url' && value) paths.push(value);
  }
  if (item && !item.get('url')) throw new Error(INVALID_MANIFEST);
  return paths;
}

function readNotes(marker: string, lines: readonly string[]): string {
  const indent = lines.find((line) => line.trim())?.match(/^ +/u)?.[0];
  if (!indent) return '';
  const content = lines.map((line) => {
    if (!line.trim()) return '';
    if (!line.startsWith(indent)) throw new Error(INVALID_MANIFEST);
    return line.slice(indent.length);
  });
  const literal = content.join('\n');
  // 折叠样式把普通连续行接成一句，保留段落和缩进的 Markdown 行。
  const notes = marker.startsWith('>')
    ? literal.replace(/^(\S[^\r\n\u2028\u2029]*)\n+(?=\S)/gmu, (match, line: string) => {
        const breaks = match.length - line.length;
        return line + (breaks === 1 ? ' ' : '\n'.repeat(breaks - 1));
      })
    : literal;
  if (marker.endsWith('+')) return notes + '\n';
  // 从末尾裁剪换行，避免正则在长空行后遇到正文时反复回溯。
  let end = notes.length;
  while (end > 0 && notes[end - 1] === '\n') end--;
  return marker.endsWith('-') || end === 0 ? notes.slice(0, end) : notes.slice(0, end) + '\n';
}

/** 只接受更新清单所需的 YAML 子集。重复键、缩进错误和复杂 YAML 值视为损坏。 */
export function parseMacUpdateManifest(body: string): MacUpdateManifest {
  const lines = body.replace(/\r?\n$/u, '').split(/\r?\n/u);
  const seen = new Set<string>();
  let version = '';
  let path = '';
  let filePaths: string[] = [];
  let publishedAt: string | undefined;
  let releaseNotes: string | undefined;
  for (let index = 0; index < lines.length;) {
    const line = lines[index++] ?? '';
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const [key, raw] = readEntry(line);
    if (seen.has(key)) throw new Error(INVALID_MANIFEST);
    seen.add(key);

    const notesMarker =
      key === 'releaseNotes' ? /^([|>][-+]?)(?: +#.*)?$/u.exec(raw)?.[1] : undefined;
    if (key === 'files' || notesMarker) {
      const start = index;
      while (index < lines.length) {
        const child = lines[index] ?? '';
        if (
          child.trim() &&
          !child.startsWith(' ') &&
          !(key === 'files' && child.startsWith('- '))
        ) {
          break;
        }
        index++;
      }
      const children = lines.slice(start, index);
      if (key === 'files') {
        if (raw && raw !== '[]' && !raw.startsWith('#')) throw new Error(INVALID_MANIFEST);
        if (raw === '[]' && children.some((child) => child.trim()))
          throw new Error(INVALID_MANIFEST);
        filePaths = readFilePaths(children);
      } else if (notesMarker) {
        releaseNotes = readNotes(notesMarker, children);
      }
      continue;
    }

    const value = readScalar(raw);
    if (key === 'version') version = value;
    if (key === 'path') path = value;
    if (key === 'releaseDate') publishedAt = value;
    if (key === 'releaseNotes') releaseNotes = value;
  }
  if (!version) throw new Error(INVALID_MANIFEST);
  return {
    version,
    paths: path ? [path, ...filePaths] : filePaths,
    ...(publishedAt ? { publishedAt } : {}),
    ...(releaseNotes ? { releaseNotes: releaseNotes.slice(0, MAX_NOTES_LENGTH) } : {}),
  };
}
