import { createHash } from 'node:crypto';
import { closeSync, lstatSync, readSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, win32 } from 'node:path';
import type { CourseDocument, CourseEpisodeRef, ProvenanceSource } from '@linetest/contracts';
import { canonicalPath } from '../../../infra/acp-policy.js';
import {
  courseEpisodeDirectory,
  coursePath,
  openCourseFile,
  readCourseEpisodeWork,
} from './course-repository.js';

export const COURSE_INDEX_FILE = '.linetest-course/index.sqlite';

export const COURSE_INDEX_DDL = `
  PRAGMA locking_mode = EXCLUSIVE;
  BEGIN IMMEDIATE;
  CREATE TABLE IF NOT EXISTS episode_stats (
    episode_id TEXT PRIMARY KEY, episode_title TEXT NOT NULL, relative_dir TEXT NOT NULL,
    episode_order INTEGER NOT NULL, duration_ticks INTEGER NOT NULL, clip_count INTEGER NOT NULL,
    needs_review_count INTEGER NOT NULL, unconfirmed_license_count INTEGER NOT NULL,
    is_present INTEGER NOT NULL, updated_at TEXT
  );
  CREATE TABLE IF NOT EXISTS course_provenance (
    episode_id TEXT NOT NULL, episode_title TEXT NOT NULL, relative_dir TEXT NOT NULL,
    clip_id TEXT NOT NULL, clip_title TEXT NOT NULL, start_tick INTEGER NOT NULL,
    end_tick INTEGER NOT NULL, provenance_id TEXT NOT NULL, source_kind TEXT NOT NULL,
    source_path TEXT NOT NULL, source_file TEXT, source_filename TEXT, content_sha256 TEXT,
    source_json TEXT NOT NULL, already_needs_review INTEGER NOT NULL,
    stale INTEGER NOT NULL DEFAULT 0, reason TEXT,
    PRIMARY KEY (episode_id, clip_id, provenance_id)
  );
  CREATE INDEX IF NOT EXISTS course_provenance_path ON course_provenance(source_path);
  CREATE INDEX IF NOT EXISTS course_provenance_file ON course_provenance(source_file);
  CREATE INDEX IF NOT EXISTS course_provenance_filename ON course_provenance(source_filename);
  CREATE INDEX IF NOT EXISTS course_provenance_kind ON course_provenance(source_kind);
  CREATE INDEX IF NOT EXISTS course_provenance_stale ON course_provenance(episode_id, clip_id) WHERE stale = 1;
  CREATE TABLE IF NOT EXISTS source_scan (file TEXT PRIMARY KEY, sha256 TEXT, reason TEXT);
  CREATE TABLE IF NOT EXISTS scan_meta (id INTEGER PRIMARY KEY CHECK (id = 1), scanned_at TEXT NOT NULL);
  COMMIT;
`;

export type SourceObservation = { sha256: string; reason: null } | { sha256: null; reason: string };

function isMissing(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

export function sourcePathName(file: string) {
  return file.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '');
}

export function sourceFile(directory: string, name: string) {
  if (isAbsolute(name) || win32.isAbsolute(name)) return name;
  // 保留原始穿越段给扫描校验，避免 join 将不安全路径变成合法绝对路径。
  return directory.replaceAll('\\', '/').replace(/\/$/, '') + '/' + name;
}

export function sourceName(source: ProvenanceSource) {
  if ('file' in source) return source.file;
  if (source.kind === 'asset') return source.origin ?? source.assetId;
  return source.origin;
}

export function sharedFiles(directory: string, course: CourseDocument) {
  const files = new Map<string, string | undefined>();
  for (const source of course.sharedSources)
    if (source.kind !== 'asset_dir')
      files.set(sourceFile(directory, sourcePathName(source.path)), source.sha256);
  return files;
}

export function protectedConfigPaths(configPath: string) {
  const paths = new Set<string>();
  for (const file of [configPath, join(homedir(), '.linetest/config.json')]) {
    const path = resolve(file);
    paths.add(path);
    try {
      paths.add(join(canonicalPath(dirname(path)), basename(path)));
      // 应用可通过软链接加载配置；登记其实际路径也不能取得配置内容。
      paths.add(realpathSync.native(path));
    } catch {
      // 配置尚未创建时仍保留其预期路径。
    }
  }
  return paths;
}

export function observeSource(file: string, configPaths: ReadonlySet<string>): SourceObservation {
  try {
    const path = canonicalPath(file);
    if (path !== resolve(file) || configPaths.has(path))
      throw new Error('出处不能通过链接或指向应用配置');
    const fd = openCourseFile(path);
    try {
      const hash = createHash('sha256');
      const buffer = Buffer.alloc(64 * 1024);
      let count: number;
      while ((count = readSync(fd, buffer)) > 0) hash.update(buffer.subarray(0, count));
      return { sha256: hash.digest('hex'), reason: null };
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    return { sha256: null, reason: isMissing(error) ? '源文件缺失' : '无法安全读取源文件' };
  }
}

export function episodeManifest(courseDir: string, episode: CourseEpisodeRef) {
  const directory = courseEpisodeDirectory(courseDir, episode.relativeDir);
  const path = coursePath(courseDir, episode.relativeDir + '/linetest.json');
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw new Error('课节清单必须是普通文件');
  return {
    directory,
    path,
    modifiedAt: stat && new Date(Number(stat.mtimeMs)).toISOString(),
    // 单集原子保存会更换 inode；也识别外部直接编辑、删除与恢复。
    signature: stat && [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':'),
  };
}

export type EpisodeManifest = ReturnType<typeof episodeManifest>;

export function readIndexedWork(manifest: EpisodeManifest) {
  if (manifest.signature === undefined) return;
  try {
    return readCourseEpisodeWork(manifest.path);
  } catch {
    // 单节清单读不到或解析失败时按缺失处理，索引仍能汇总健康课节。
    return undefined;
  }
}

export function courseIndexPath(directory: string) {
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    const path = coursePath(directory, COURSE_INDEX_FILE + suffix);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) throw new Error('课程索引必须是独立普通文件');
  }
  return coursePath(directory, COURSE_INDEX_FILE);
}

export function courseFileIdentity(path: string) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return stat && String(stat.dev) + ':' + String(stat.ino);
}
