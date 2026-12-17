import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, extname, isAbsolute, join, relative } from 'node:path';
import { z } from 'zod';
import type { AuthorizedFolderSummary } from '@linetest/contracts';
import { mediaMime } from '../../media/index.js';
import { writeFileAtomic } from '../../../infra/atomic-fs.js';

const STORAGE_REL = join('.linetest', 'authorized-folders.json');
const MAX_SCAN_DEPTH = 4;
const MAX_SCAN_FILES = 200;
const MAX_DOC_BYTES = 32 * 1024;
const IGNORED_DIRS = new Set(['node_modules', '.git', '.linetest', '.DS_Store', '__MACOSX']);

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
});

export interface AuthorizedFolderRecord {
  readonly id: string;
  readonly name: string;
  readonly path: string;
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
  const real = realpathSync.native(filePath);
  const st = lstatSync(real);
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

function readStoredFolders(workDirectory: string): { id: string; name: string; path: string }[] {
  const file = join(workDirectory, STORAGE_REL);
  try {
    const raw = readFileSync(file, 'utf8');
    const parsed = StoredFoldersFileSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return [];
    return parsed.data.folders.filter((entry) => {
      try {
        return statSync(entry.path).isDirectory();
      } catch {
        return false;
      }
    });
  } catch {
    return [];
  }
}

function writeStoredFolders(
  workDirectory: string,
  folders: readonly { id: string; name: string; path: string }[],
): void {
  const file = join(workDirectory, STORAGE_REL);
  mkdirSync(join(workDirectory, '.linetest'), { recursive: true });
  writeFileAtomic(file, JSON.stringify({ folders }, null, 2));
}

/** 列出当前作品全部可读授权目录（作品级授权目录 + 全局本地素材库，若已配置）。 */
export function listAuthorizedFolders(
  workDirectory: string,
  globalLibraryDir?: string,
): AuthorizedFolderRecord[] {
  const records: AuthorizedFolderRecord[] = [];
  const seenPaths = new Set<string>();

  for (const stored of readStoredFolders(workDirectory)) {
    try {
      const canonical = realpathSync.native(stored.path);
      if (seenPaths.has(canonical)) continue;
      seenPaths.add(canonical);
      records.push({ id: stored.id, name: stored.name, path: canonical, source: 'work' });
    } catch {
      // 失效目录跳过
    }
  }

  if (globalLibraryDir) {
    try {
      const canonical = realpathSync.native(globalLibraryDir);
      if (statSync(canonical).isDirectory() && !seenPaths.has(canonical)) {
        seenPaths.add(canonical);
        records.push({
          id: 'local_media_library',
          name: basename(canonical) || '本地素材库',
          path: canonical,
          source: 'library',
        });
      }
    } catch {
      // 全局目录不存在时忽略
    }
  }

  return records;
}

/** 将用户显式选择的本地目录加入当前作品的授权目录列表（幂等去重）。 */
export function addAuthorizedFolder(
  workDirectory: string,
  directoryPath: string,
): AuthorizedFolderRecord {
  const canonical = realpathSync.native(directoryPath);
  const st = statSync(canonical);
  if (!st.isDirectory()) throw new Error('所选路径不是文件夹');
  const stored = readStoredFolders(workDirectory);
  const existing = stored.find((entry) => {
    try {
      return realpathSync.native(entry.path) === canonical;
    } catch {
      return false;
    }
  });
  if (existing) {
    return { id: existing.id, name: existing.name, path: canonical, source: 'work' };
  }
  const created = {
    id: `folder-${randomUUID().slice(0, 8)}`,
    name: basename(canonical) || '素材文件夹',
    path: canonical,
  };
  writeStoredFolders(workDirectory, [...stored, created]);
  return { ...created, source: 'work' };
}

/** 从当前作品移除指定授权目录（不影响原磁盘文件）。 */
export function removeAuthorizedFolder(workDirectory: string, folderId: string): boolean {
  const stored = readStoredFolders(workDirectory);
  const next = stored.filter((entry) => entry.id !== folderId);
  if (next.length === stored.length) return false;
  writeStoredFolders(workDirectory, next);
  return true;
}

function tryCollectAuthorizedFile(
  rootPath: string,
  fullPath: string,
): AuthorizedFolderFile | undefined {
  const kind = classifyLocalFile(fullPath);
  if (!kind) return undefined;
  let sizeBytes: number;
  try {
    sizeBytes = statSync(fullPath).size;
  } catch {
    return undefined;
  }
  const rel = relative(rootPath, fullPath).split('\\').join('/');
  if (!rel || rel.startsWith('..')) return undefined;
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
      if (entry.name.startsWith('.') || IGNORED_DIRS.has(entry.name) || entry.isSymbolicLink())
        continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      if (files.length >= MAX_SCAN_FILES) {
        if (classifyLocalFile(full)) {
          truncated = true;
          break;
        }
        continue;
      }
      const collected = tryCollectAuthorizedFile(folder.path, full);
      if (!collected) continue;
      files.push(collected);
      if (collected.kind === 'document') docCount++;
      else mediaCount++;
    }
  };

  walk(folder.path, 0);
  return {
    id: folder.id,
    name: folder.name,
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
  return listAuthorizedFolders(workDirectory, globalLibraryDir).map((folder) => {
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
  const cleaned = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned || cleaned.split('/').includes('..')) {
    throw new Error('相对路径不合法');
  }
  const root = realpathSync.native(folder.path);
  const candidate = join(root, cleaned);
  let target: string;
  try {
    target = realpathSync.native(candidate);
  } catch {
    throw new Error(`授权目录中找不到文件：${cleaned}`);
  }
  const rel = relative(root, target).split('\\').join('/');
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error('文件路径超出已授权目录边界');
  }
  if (!statSync(target).isFile()) {
    throw new Error('目标路径不是普通文件');
  }
  return { folder, absolutePath: target, relativePath: rel };
}
