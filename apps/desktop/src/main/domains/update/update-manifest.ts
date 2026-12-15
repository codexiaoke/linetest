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

function isIgnoredLine(line: string): boolean {
  return !line.trim() || line.trimStart().startsWith('#');
}

function addFileField(item: Map<string, string>, field: string, paths: string[]): void {
  const [key, rawValue] = readEntry(field);
  if (item.has(key)) throw new Error(INVALID_MANIFEST);
  const value = readScalar(rawValue);
  item.set(key, value);
  if (key === 'url' && value) paths.push(value);
}

interface FileListState {
  item?: Map<string, string>;
  indent?: number;
}

function startFileItem(state: FileListState, prefix: string, count: number): Map<string, string> {
  state.indent ??= prefix.length;
  const incompletePrevious = Boolean(state.item && !state.item.get('url'));
  if (state.indent !== prefix.length || incompletePrevious || count === MAX_FILES) {
    throw new Error(INVALID_MANIFEST);
  }
  state.item = new Map();
  return state.item;
}

function readFilePaths(lines: readonly string[]): string[] {
  const paths: string[] = [];
  const state: FileListState = {};
  for (const line of lines) {
    if (isIgnoredLine(line)) continue;
    const entry = /^( *)- (.*)$/u.exec(line);
    if (entry) {
      const item = startFileItem(state, entry[1] ?? '', paths.length);
      addFileField(item, entry[2] ?? '', paths);
      continue;
    }
    const leadingSpaces = line.match(/^ */u)?.[0].length ?? 0;
    if (!state.item || state.indent === undefined || leadingSpaces !== state.indent + 2) {
      throw new Error(INVALID_MANIFEST);
    }
    addFileField(state.item, line.trimStart(), paths);
  }
  if (state.item && !state.item.get('url')) throw new Error(INVALID_MANIFEST);
  return paths;
}

function collectBlockLines(
  lines: readonly string[],
  start: number,
  allowListItem: boolean,
): { children: string[]; nextIndex: number } {
  let index = start;
  while (index < lines.length) {
    const child = lines[index] ?? '';
    const isTopLevel =
      child.trim().length > 0 &&
      !child.startsWith(' ') &&
      !(allowListItem && child.startsWith('- '));
    if (isTopLevel) break;
    index++;
  }
  return { children: lines.slice(start, index), nextIndex: index };
}

function parseFilesBlock(raw: string, children: readonly string[]): string[] {
  if (raw && raw !== '[]' && !raw.startsWith('#')) throw new Error(INVALID_MANIFEST);
  if (raw === '[]' && children.some((child) => child.trim())) throw new Error(INVALID_MANIFEST);
  return readFilePaths(children);
}

interface ManifestFields {
  version: string;
  path: string;
  filePaths: string[];
  publishedAt?: string | undefined;
  releaseNotes?: string | undefined;
}

function assignScalarField(fields: ManifestFields, key: string, value: string): void {
  if (key === 'version') fields.version = value;
  else if (key === 'path') fields.path = value;
  else if (key === 'releaseDate') fields.publishedAt = value;
  else if (key === 'releaseNotes') fields.releaseNotes = value;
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
  const fields: ManifestFields = { version: '', path: '', filePaths: [] };
  for (let index = 0; index < lines.length;) {
    const line = lines[index++] ?? '';
    if (isIgnoredLine(line)) continue;
    const [key, raw] = readEntry(line);
    if (seen.has(key)) throw new Error(INVALID_MANIFEST);
    seen.add(key);

    const notesMarker =
      key === 'releaseNotes' ? /^([|>][-+]?)(?: +#.*)?$/u.exec(raw)?.[1] : undefined;
    if (key === 'files' || notesMarker) {
      const { children, nextIndex } = collectBlockLines(lines, index, key === 'files');
      index = nextIndex;
      if (key === 'files') fields.filePaths = parseFilesBlock(raw, children);
      else if (notesMarker) fields.releaseNotes = readNotes(notesMarker, children);
      continue;
    }
    assignScalarField(fields, key, readScalar(raw));
  }
  if (!fields.version) throw new Error(INVALID_MANIFEST);
  return {
    version: fields.version,
    paths: fields.path ? [fields.path, ...fields.filePaths] : fields.filePaths,
    ...(fields.publishedAt ? { publishedAt: fields.publishedAt } : {}),
    ...(fields.releaseNotes
      ? { releaseNotes: fields.releaseNotes.slice(0, MAX_NOTES_LENGTH) }
      : {}),
  };
}
