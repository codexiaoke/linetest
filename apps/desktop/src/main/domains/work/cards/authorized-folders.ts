import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import { z } from 'zod';
import type { AuthorizedFolderSummary } from '@linetest/contracts';
import { mediaMime } from '../../media/index.js';
import { workPath } from '../../../infra/acp-policy.js';
import { writeFileAtomic } from '../../../infra/atomic-fs.js';
import {
  isPrivateLocalName,
  isReferenceMediaPath,
  isSafeLocalRelativePath,
  REFERENCE_FOLDER_REL,
  verifiedLocalPath,
} from '../../../infra/local-path-policy.js';

const REFERENCE_ID = 'work_references';
const INVALID_REFERENCE_FILE = '参考素材文件夹里只能导入图片、视频和音频。';
const STORAGE_REL = join('.linetest', 'authorized-folders.json');
const MAX_SCAN_DEPTH = 6;
const MAX_SCAN_FILES = 1000;
const MAX_DOC_BYTES = 32 * 1024;
const IGNORED_DIRS = new Set(['node_modules', '__MACOSX']);

/** 仅供展示摘要检测外部替换或删除。打开文件时仍须实时核验授权清单和规范路径。 */
export function authorizedFoldersStamp(workDirectory: string) {
  try {
    const file = statSync(join(workDirectory, STORAGE_REL), { throwIfNoEntry: false });
    return file && [file.ino, file.size, file.mtimeMs, file.ctimeMs].join('/');
  } catch {
    return 'unreadable';
  }
}

const DOCUMENT_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.srt',
  '.vtt',
  '.json',
  '.csv',
  '.yaml',
  '.yml',
]);

const StoredFolderSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  path: z.string().min(1),
});

const StoredFoldersFileSchema = z.strictObject({
  folders: z.array(StoredFolderSchema).default([]),
  files: z.array(StoredFolderSchema).default([]),
});

export interface AuthorizedFolderRecord {
  readonly id: string;
  readonly name: string;
  /** 单文稿记录保存文件自身的真实路径，绝不能把父目录用作授权根。 */
  readonly path: string;
  readonly singleFile?: true;
  readonly source: 'work' | 'library';
}

export interface AuthorizedFolderFile {
  readonly path: string;
  readonly kind: 'video' | 'image' | 'audio' | 'document';
  readonly sizeBytes: number;
}

export interface ScannedAuthorizedFolder {
  readonly id: string;
  readonly name: string;
  /** 已经过 verifiedLocalPath 校验的真实目录或单文稿磁盘路径。 */
  readonly path: string;
  readonly source: 'work' | 'library';
  readonly files: AuthorizedFolderFile[];
  readonly mediaCount: number;
  readonly docCount: number;
  readonly truncated: boolean;
}

export function isSupportedDocumentFile(filePath: string): boolean {
  return DOCUMENT_EXTENSIONS.has(extname(filePath).toLowerCase());
}

export function classifyLocalFile(
  filePath: string,
): 'video' | 'image' | 'audio' | 'document' | undefined {
  const mime = mediaMime(filePath);
  if (mime) {
    const prefix = mime.split('/')[0];
    if (prefix === 'video' || prefix === 'image' || prefix === 'audio') return prefix;
  }
  if (isSupportedDocumentFile(filePath)) return 'document';
  return undefined;
}

/** 安全读取 UTF-8 参考文稿（上限 32 KiB），拒绝二进制或越界路径。 */
export function readLocalDocumentFile(filePath: string): {
  name: string;
  text: string;
  bytes: number;
  truncated: boolean;
} {
  const { path: real, stat: st } = verifiedLocalPath(filePath);
  if (!st.isFile()) throw new Error('所选路径不是普通文件');
  const raw = readFileSync(real);
  const capped = raw.byteLength > MAX_DOC_BYTES ? raw.subarray(0, MAX_DOC_BYTES) : raw;
  const decoded = new TextDecoder('utf-8', { fatal: false }).decode(capped);
  if (decoded.includes('\0')) throw new Error('暂不支持读取二进制文档');
  const text = decoded.trim();
  if (!text) throw new Error('文稿内容为空');
  return {
    name: basename(real),
    text,
    bytes: raw.byteLength,
    truncated: raw.byteLength > MAX_DOC_BYTES,
  };
}

type StoredGrants = z.infer<typeof StoredFoldersFileSchema>;

function readStoredFolders(workDirectory: string): StoredGrants {
  const file = workPath(workDirectory, STORAGE_REL);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return { folders: [], files: [] };
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('授权清单不是独立文件');
  // 旧清单没有 files。损坏清单不可当成空清单覆盖写入。
  return StoredFoldersFileSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
}

function writeStoredFolders(workDirectory: string, grants: StoredGrants): void {
  const file = workPath(workDirectory, STORAGE_REL);
  mkdirSync(dirname(file), { recursive: true });
  writeFileAtomic(file, JSON.stringify(grants, null, 2));
}

function checkedGrantPath(input: string, singleFile: boolean): string {
  const { path, stat } = verifiedLocalPath(input);
  if (singleFile ? !stat.isFile() || !isSupportedDocumentFile(path) : !stat.isDirectory()) {
    throw new Error('所选路径与授权类型不符');
  }
  return path;
}

/** 仅在导演索取位置时建目录。固定授权随作品移动，不把绝对路径写进授权清单。 */
export function referenceFolder(workDirectory: string, create = false) {
  try {
    const path = workPath(workDirectory, REFERENCE_FOLDER_REL);
    if (create) mkdirSync(path, { recursive: true });
    return { folderId: REFERENCE_ID, path: checkedGrantPath(path, false) };
  } catch {
    // 目录被链接或文件占用时不向导演提供写入位置，其他授权和大纲仍可用。
    return undefined;
  }
}

/** 作品目录、独立文稿及全局素材库共享已有展示协议。每次重读都核验目标仍为原授权类型。 */
export function listAuthorizedFolders(
  workDirectory: string,
  globalLibraryDir?: string,
): AuthorizedFolderRecord[] {
  const records = new Map<string, AuthorizedFolderRecord>();
  function append(record: AuthorizedFolderRecord) {
    if (record.id === REFERENCE_ID) return;
    try {
      const path = checkedGrantPath(record.path, record.singleFile === true);
      if (!records.has(path)) records.set(path, { ...record, path });
    } catch {
      // 已失效、越界或被替换的单项不能影响其他授权。
    }
  }
  try {
    const { folders, files } = readStoredFolders(workDirectory);
    for (const folder of folders) append({ ...folder, source: 'work' });
    for (const file of files) append({ ...file, source: 'work', singleFile: true });
  } catch {
    // 作品清单损坏时只保留独立配置的全局库。
  }
  if (globalLibraryDir) {
    append({
      id: 'local_media_library',
      name: basename(globalLibraryDir) || '本地素材库',
      path: globalLibraryDir,
      source: 'library',
    });
  }
  // 手动授权有独立 ID 和撤销语义，即使用户选了同一目录，也不能让旧授权失效。
  const folders = [...records.values()];
  const reference = referenceFolder(workDirectory);
  if (reference) {
    const { path, folderId: id } = reference;
    folders.push({ id, name: basename(path), path, source: 'work' });
  }
  return folders;
}

function addGrant(workDirectory: string, input: string, kind: keyof StoredGrants) {
  const path = checkedGrantPath(input, kind === 'files');
  const grants = readStoredFolders(workDirectory);
  const existing = grants[kind].find((entry) => entry.path === path);
  const entry = existing ?? {
    id: (kind === 'files' ? 'file-' : 'folder-') + randomUUID().slice(0, 8),
    name: basename(path),
    path,
  };
  if (!existing) {
    grants[kind].push(entry);
    writeStoredFolders(workDirectory, grants);
  }
  return { ...entry, source: 'work' as const, added: !existing };
}

/** 仅在首次授权该真实目录时落盘。 */
export function addAuthorizedFolder(workDirectory: string, directoryPath: string) {
  return addGrant(workDirectory, directoryPath, 'folders');
}

/** 独立文稿只加入文件清单，扫描与解析都不允许向上取父目录。 */
export function addAuthorizedDocument(workDirectory: string, path: string): boolean {
  return addGrant(workDirectory, path, 'files').added;
}

/** 目录和单文稿沿用同一个撤销入口，失效授权也能移除。 */
export function removeAuthorizedFolder(workDirectory: string, folderId: string): boolean {
  const { folders, files } = readStoredFolders(workDirectory);
  const next = {
    folders: folders.filter((entry) => entry.id !== folderId),
    files: files.filter((entry) => entry.id !== folderId),
  };
  if (next.folders.length === folders.length && next.files.length === files.length) return false;
  writeStoredFolders(workDirectory, next);
  return true;
}

function tryCollectAuthorizedFile(
  folder: AuthorizedFolderRecord,
  fullPath: string,
): AuthorizedFolderFile | undefined {
  const kind = classifyLocalFile(fullPath);
  if (!kind) return undefined;
  let sizeBytes: number;
  try {
    const stat = lstatSync(fullPath);
    if (!stat.isFile() || stat.nlink !== 1) return undefined;
    sizeBytes = stat.size;
  } catch {
    return undefined;
  }
  const rel = folder.singleFile
    ? basename(fullPath)
    : relative(folder.path, fullPath).split(sep).join('/');
  if (!rel || rel.startsWith('..')) return undefined;
  if (folder.id === REFERENCE_ID && !isReferenceMediaPath(REFERENCE_FOLDER_REL + '/' + rel))
    return undefined;
  return { path: rel, kind, sizeBytes };
}

/** 扫描单个授权目录内的音视频、图片与参考文稿，忽略隐藏与系统目录。 */
export function scanAuthorizedFolder(folder: AuthorizedFolderRecord): ScannedAuthorizedFolder {
  const files: AuthorizedFolderFile[] = [];
  let mediaCount = 0;
  let docCount = 0;
  let truncated = false;

  const walk = (dir: string, depth: number) => {
    if (depth > MAX_SCAN_DEPTH || truncated) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    for (const entry of entries) {
      if (truncated) break;
      if (isPrivateLocalName(entry.name) || IGNORED_DIRS.has(entry.name) || entry.isSymbolicLink())
        continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const collected = tryCollectAuthorizedFile(folder, full);
      if (!collected) continue;
      if (files.length >= MAX_SCAN_FILES) {
        truncated = true;
        break;
      }
      files.push(collected);
      if (collected.kind === 'document') docCount++;
      else mediaCount++;
    }
  };

  try {
    const path = checkedGrantPath(folder.path, folder.singleFile === true);
    if (folder.singleFile) {
      const file = tryCollectAuthorizedFile(folder, path);
      if (file) files.push(file);
      docCount = files.length;
    } else walk(path, 0);
  } catch {
    // 枚举前路径可能已被移走或换成链接。
  }
  return {
    id: folder.id,
    name: folder.name,
    path: folder.path,
    source: folder.source,
    files,
    mediaCount,
    docCount,
    truncated,
  };
}

export function summarizeAuthorizedFolders(
  workDirectory: string,
  globalLibraryDir?: string,
): AuthorizedFolderSummary[] {
  // 输入框只展示可由用户管理的授权，固定目录不提供撤销入口。
  return listAuthorizedFolders(workDirectory, globalLibraryDir)
    .filter((folder) => folder.id !== REFERENCE_ID)
    .map((folder) => {
      const scanned = scanAuthorizedFolder(folder);
      return {
        id: scanned.id,
        name: scanned.name,
        mediaCount: scanned.mediaCount,
        docCount: scanned.docCount,
        source: scanned.source,
      };
    });
}

/** 严格在授权目录内解析相对路径，拒绝软链越界与路径穿越。 */
export function resolveAuthorizedFile(
  workDirectory: string,
  folderId: string,
  relativePath: string,
  globalLibraryDir?: string,
): { folder: AuthorizedFolderRecord; absolutePath: string; relativePath: string } {
  const folder = listAuthorizedFolders(workDirectory, globalLibraryDir).find(
    (entry) => entry.id === folderId,
  );
  if (!folder) {
    throw new Error(`找不到已授权的目录：${folderId}，请先在输入框中关联该素材文件夹`);
  }
  if (!isSafeLocalRelativePath(relativePath)) throw new Error('相对路径不合法');
  const cleaned = relativePath.replaceAll('\\', '/');
  if (folderId === REFERENCE_ID && !isReferenceMediaPath(REFERENCE_FOLDER_REL + '/' + cleaned)) {
    throw new Error(INVALID_REFERENCE_FILE);
  }
  if (folder.singleFile) {
    if (cleaned !== basename(folder.path)) throw new Error('未授权该文稿');
    return { folder, absolutePath: folder.path, relativePath: cleaned };
  }
  let verified;
  try {
    verified = verifiedLocalPath(join(folder.path, cleaned));
  } catch {
    // 文件系统异常带本机绝对路径，只向导演返回本次请求的相对路径。
    throw new Error(`找不到文件或文件路径超出已授权目录边界：${cleaned}`);
  }
  const { path: target, stat } = verified;
  const rel = relative(folder.path, target).replaceAll('\\', '/');
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error('文件路径超出已授权目录边界');
  }
  if (!stat.isFile() || !classifyLocalFile(target)) throw new Error('目标不是受支持的普通文件');
  return { folder, absolutePath: target, relativePath: rel };
}
