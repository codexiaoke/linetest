import { createHash } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, readSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  posix,
  relative,
  resolve,
  sep,
  win32,
} from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CourseEpisodeStatusSchema,
  isHostAsset,
  CourseProvenanceHitSchema,
  type CourseDocument,
  type CourseEpisodeRef,
  type CourseEpisodeStatus,
  type CourseProvenanceHit,
  type ProvenanceSource,
} from '@linetest/contracts';
import { resolveTimeline } from '@linetest/core';
import { canonicalPath } from './acp-policy.js';
import { AppConfigStore } from './config-store.js';
import {
  courseEpisodeDirectory,
  coursePath,
  openCourseFile,
  readCourseEpisodeWork,
} from './course-repository.js';

const INDEX_FILE = '.linetest-course/index.sqlite';

/** 可按完整路径、文件名、来源种类和过期状态组合查找。 */
export interface CourseProvenanceQuery {
  file?: string | undefined;
  sourceKind?: string | undefined;
  onlyStale?: boolean | undefined;
}

/** 一次扫描提交后的过期片段及扫描完成时间（ISO 8601）。 */
export interface CourseProvenanceScan {
  staleHits: CourseProvenanceHit[];
  scannedAt: string;
}

type SourceObservation = { sha256: string; reason: null } | { sha256: null; reason: string };

function isMissing(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function sourcePathName(file: string) {
  return file.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '');
}

function sourceFile(directory: string, name: string) {
  if (isAbsolute(name) || win32.isAbsolute(name)) return name;
  // 保留原始穿越段给扫描校验，避免 join 将不安全路径变成合法绝对路径。
  return directory.replaceAll('\\', '/').replace(/\/$/, '') + '/' + name;
}

function sourceName(source: ProvenanceSource) {
  if ('file' in source) return source.file;
  if (source.kind === 'asset') return source.origin ?? source.assetId;
  return source.origin;
}

function sharedFiles(directory: string, course: CourseDocument) {
  const files = new Map<string, string | undefined>();
  for (const source of course.sharedSources)
    if (source.kind !== 'asset_dir')
      files.set(sourceFile(directory, sourcePathName(source.path)), source.sha256);
  return files;
}

function protectedConfigPaths(configPath: string) {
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

function observeSource(file: string, configPaths: ReadonlySet<string>): SourceObservation {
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

function episodeManifest(courseDir: string, episode: CourseEpisodeRef) {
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
type EpisodeManifest = ReturnType<typeof episodeManifest>;

function readIndexedWork(manifest: EpisodeManifest) {
  if (manifest.signature === undefined) return;
  try {
    return readCourseEpisodeWork(manifest.path);
  } catch {
    // 单节清单读不到或解析失败时按缺失处理，索引仍能汇总健康课节。
    return undefined;
  }
}

function indexPath(directory: string) {
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    const path = coursePath(directory, INDEX_FILE + suffix);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) throw new Error('课程索引必须是独立普通文件');
  }
  return coursePath(directory, INDEX_FILE);
}

function fileIdentity(path: string) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return stat && String(stat.dev) + ':' + String(stat.ino);
}

/** 课程索引由打开的会话独占；单集清单和共享来源登记是派生索引的事实源。 */
export class CourseIndexDb {
  private readonly db: DatabaseSync;
  private readonly identity: string | undefined;
  private readonly newIndex: boolean;
  private manifestSignature?: string;
  private closed = false;

  constructor(
    private readonly directory: string,
    private readonly configPath = new AppConfigStore().path,
  ) {
    mkdirSync(coursePath(directory, '.linetest-course'), { recursive: true, mode: 0o700 });
    const path = indexPath(directory);
    this.newIndex = fileIdentity(path) === undefined;
    this.db = new DatabaseSync(path, { timeout: 0 });
    try {
      // 写事务提交后保持文件锁，避免两个主进程同时持有同一课程的可写索引。
      this.db.exec(`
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
      `);
      this.identity = fileIdentity(path);
    } catch (error) {
      this.close();
      if (error instanceof Error && 'errcode' in error && error.errcode === 5)
        throw new Error('课程索引已被其他会话占用，请先关闭课程', { cause: error });
      throw error;
    }
  }

  /** 同一课程重开时检测缓存是否已被删除或替换。 */
  hasCurrentFile(): boolean {
    return this.identity !== undefined && this.identity === fileIdentity(indexPath(this.directory));
  }

  private transaction(run: () => void) {
    if (!this.hasCurrentFile()) throw new Error('课程索引已变化，请重新打开课程');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      run();
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /** 强制更新派生行；索引丢失时只自动核对课程内的源文件。 */
  rebuildFromCourse(courseDir: string, course: CourseDocument, restoreScan = false): void {
    this.refresh(courseDir, course, true);
    if (restoreScan && this.newIndex) {
      // 先判断原始路径范围，打开课程时不探测外部文件或其祖先。
      const files = [...this.filesToScan(courseDir, course)].filter((file) => {
        if (!isAbsolute(file)) return false;
        const rel = relative(courseDir, file);
        return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
      });
      if (files.length > 0) this.saveObservations(files, false);
    }
  }

  /** 课节独立编辑时按清单签名失效，普通快照及反查复用 SQLite。 */
  refreshFromCourse(courseDir: string, course: CourseDocument): void {
    this.refresh(courseDir, course, false);
  }

  private refresh(courseDir: string, course: CourseDocument, force: boolean) {
    if (courseDir !== this.directory) throw new Error('课程索引与课程目录不符');
    const episodes = course.episodes.map((episode) => ({
      episode,
      manifest: episodeManifest(courseDir, episode),
    }));
    const shared = sharedFiles(courseDir, course);
    const signature = JSON.stringify([
      [...shared],
      episodes.map(({ episode, manifest }) => [episode, manifest.signature]),
    ]);
    if (!force && signature === this.manifestSignature) return;
    this.transaction(() => {
      this.db.exec('DELETE FROM course_provenance; DELETE FROM episode_stats');
      for (const { episode, manifest } of episodes) this.indexEpisode(episode, manifest, shared);
      this.applyObservations();
    });
    this.manifestSignature = signature;
  }

  private indexEpisode(
    episode: CourseEpisodeRef,
    manifest: EpisodeManifest,
    shared: ReadonlyMap<string, string | undefined>,
  ) {
    const work = readIndexedWork(manifest);
    const timeline = work ? resolveTimeline(work).clips : [];
    const clips = new Map(
      work?.tracks.flatMap((track) => track.clips.map((clip) => [clip.id, clip])),
    );
    const insert = this.db.prepare(`
      INSERT INTO course_provenance (
        episode_id, episode_title, relative_dir, clip_id, clip_title, start_tick, end_tick,
        provenance_id, source_kind, source_path, source_file, source_filename, content_sha256,
        source_json, already_needs_review
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    let durationTicks = 0;
    let needsReviewCount = 0;
    const hostIds = new Set(work?.assets.filter(isHostAsset).map((asset) => asset.id));
    let unconfirmedLicenseCount =
      work?.assets.filter(
        (asset) => !hostIds.has(asset.id) && asset.licenseStatus === 'unconfirmed',
      ).length ?? 0;
    for (const { clipId, range } of timeline) {
      const clip = clips.get(clipId);
      if (!clip) throw new Error('时间轴片段未登记');
      durationTicks = Math.max(durationTicks, range.endTick);
      const needsReview = clip.reviewFlag?.status === 'needs_review';
      if (needsReview) needsReviewCount++;
      for (const entry of clip.provenance) {
        if (
          entry.licenseStatus === 'unconfirmed' &&
          !(entry.source.kind === 'asset' && hostIds.has(entry.source.assetId))
        )
          unconfirmedLicenseCount++;
        const name = sourcePathName(sourceName(entry.source));
        const courseFile = sourceFile(this.directory, name);
        // 显式登记与 shared/ 按课程根解析，其余相对出处随独立课节移动。
        const resolvedFile =
          name.startsWith('shared/') || shared.has(courseFile)
            ? courseFile
            : sourceFile(manifest.directory, name);
        const file = 'file' in entry.source ? resolvedFile : null;
        insert.run(
          episode.id,
          episode.title,
          episode.relativeDir,
          clipId,
          clip.title,
          range.startTick,
          range.endTick,
          entry.id,
          entry.source.kind,
          name,
          file,
          file === null ? null : posix.basename(name),
          file === null ? null : (entry.contentSha256 ?? shared.get(file) ?? null),
          JSON.stringify(entry.source),
          Number(needsReview),
        );
      }
    }
    this.db
      .prepare('INSERT INTO episode_stats VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(
        episode.id,
        episode.title,
        episode.relativeDir,
        episode.order,
        durationTicks,
        clips.size,
        needsReviewCount,
        unconfirmedLicenseCount,
        Number(!!work),
        work ? (work.metadata.updatedAt ?? manifest.modifiedAt ?? null) : null,
      );
  }

  private applyObservations() {
    // 每个出处优先使用自身绑定时的指纹，共享指纹仅为没有单独指纹的出处提供基准。
    this.db.exec(`
      UPDATE course_provenance AS p SET stale = 0, reason = NULL WHERE stale = 1;
      UPDATE course_provenance AS p
         SET stale = 1, reason = COALESCE(s.reason, '源文件内容已变化')
        FROM source_scan AS s
       WHERE p.source_file = s.file AND p.content_sha256 IS NOT NULL
         AND (s.sha256 IS NULL OR p.content_sha256 <> s.sha256);
    `);
  }

  /** 通过 SQLite 查找当前索引；只在输入为单独文件名时按 basename 扩展匹配。 */
  queryProvenance(query: CourseProvenanceQuery = {}): CourseProvenanceHit[] {
    const clauses: string[] = [];
    const args: string[] = [];
    if (query.file !== undefined) {
      const name = sourcePathName(query.file);
      clauses.push('(source_path = ? OR source_file = ? OR source_filename = ?)');
      args.push(name, name, name);
    }
    if (query.sourceKind !== undefined) {
      clauses.push('source_kind = ?');
      args.push(query.sourceKind);
    }
    if (query.onlyStale) clauses.push('stale = 1');
    const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
    return this.db
      .prepare(
        `
      SELECT p.* FROM course_provenance p JOIN episode_stats e USING (episode_id)
      ${where} ORDER BY e.episode_order, e.rowid, p.start_tick, p.clip_id, p.provenance_id
    `,
      )
      .all(...args)
      .map((row) =>
        CourseProvenanceHitSchema.parse({
          episodeId: row.episode_id,
          episodeTitle: row.episode_title,
          relativeDir: row.relative_dir,
          clipId: row.clip_id,
          clipTitle: row.clip_title,
          startTick: row.start_tick,
          endTick: row.end_tick,
          provenanceId: row.provenance_id,
          source: JSON.parse(String(row.source_json)),
          stale: row.stale === 1,
          ...(row.reason !== null ? { reason: row.reason } : {}),
        }),
      );
  }

  /** 共享登记与片段引用的文件各扫描一次，磁盘读取完成后再原子替换扫描结果。 */
  scanSourceChanges(courseDir: string, course: CourseDocument): CourseProvenanceScan {
    this.refreshFromCourse(courseDir, course);
    const scannedAt = this.saveObservations(this.filesToScan(courseDir, course));
    return { staleHits: this.queryProvenance({ onlyStale: true }), scannedAt };
  }

  private filesToScan(courseDir: string, course: CourseDocument) {
    const files = new Set<string>();
    for (const [file, sha256] of sharedFiles(courseDir, course)) if (sha256) files.add(file);
    for (const row of this.db
      .prepare(
        'SELECT DISTINCT source_file FROM course_provenance WHERE content_sha256 IS NOT NULL',
      )
      .all())
      if (typeof row.source_file === 'string') files.add(row.source_file);
    return files;
  }

  private saveObservations(files: Iterable<string>, recordScan = true) {
    const configPaths = protectedConfigPaths(this.configPath);
    const observations = [...files].map(
      (file) => [file, observeSource(file, configPaths)] as const,
    );
    const scannedAt = new Date().toISOString();
    this.transaction(() => {
      this.db.exec('DELETE FROM source_scan');
      const insert = this.db.prepare('INSERT INTO source_scan VALUES (?,?,?)');
      for (const [file, { sha256, reason }] of observations) insert.run(file, sha256, reason);
      this.applyObservations();
      if (recordScan)
        this.db.prepare('INSERT OR REPLACE INTO scan_meta VALUES (1,?)').run(scannedAt);
    });
    return scannedAt;
  }

  /** 课节时长为绝对 Tick；来源过期与已保存的待核对状态以片段为单位去重。 */
  episodeStatuses(): CourseEpisodeStatus[] {
    return this.db
      .prepare(
        `
      SELECT *, needs_review_count + (
        SELECT COUNT(DISTINCT clip_id) FROM course_provenance p
         WHERE p.episode_id = e.episode_id AND p.stale = 1 AND p.already_needs_review = 0
      ) AS total_needs_review
      FROM episode_stats e ORDER BY episode_order, rowid
    `,
      )
      .all()
      .map((row) =>
        CourseEpisodeStatusSchema.parse({
          episodeId: row.episode_id,
          title: row.episode_title,
          relativeDir: row.relative_dir,
          order: row.episode_order,
          durationTicks: row.duration_ticks,
          clipCount: row.clip_count,
          needsReviewCount: row.total_needs_review,
          unconfirmedLicenseCount: row.unconfirmed_license_count,
          exists: row.is_present === 1,
          ...(row.updated_at !== null ? { updatedAt: row.updated_at } : {}),
        }),
      );
  }

  /** 最近一次显式全课扫描的时间，自动恢复课程内索引时不更新。 */
  lastScannedAt(): string | undefined {
    const row = this.db.prepare('SELECT scanned_at FROM scan_meta WHERE id = 1').get();
    return typeof row?.scanned_at === 'string' ? row.scanned_at : undefined;
  }

  /** 释放课程会话的连接，允许再次调用。 */
  close(): void {
    if (this.closed) return;
    this.db.close();
    this.closed = true;
  }
}
