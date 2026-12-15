import { mkdirSync } from 'node:fs';
import { isAbsolute, posix, relative, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CourseEpisodeStatusSchema,
  CourseProvenanceHitSchema,
  isHostAsset,
  type Clip,
  type CourseDocument,
  type CourseEpisodeRef,
  type CourseEpisodeStatus,
  type CourseProvenanceHit,
  type TickRange,
} from '@linetest/contracts';
import { resolveTimeline } from '@linetest/core';
import { AppConfigStore } from '../../../infra/config/config-store.js';
import { coursePath } from './course-repository.js';
import {
  COURSE_INDEX_DDL,
  courseFileIdentity,
  courseIndexPath,
  episodeManifest,
  observeSource,
  protectedConfigPaths,
  readIndexedWork,
  sharedFiles,
  sourceFile,
  sourceName,
  sourcePathName,
  type EpisodeManifest,
} from './course-index-helpers.js';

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

const INSERT_PROVENANCE_SQL = `
  INSERT INTO course_provenance (
    episode_id, episode_title, relative_dir, clip_id, clip_title, start_tick, end_tick,
    provenance_id, source_kind, source_path, source_file, source_filename, content_sha256,
    source_json, already_needs_review
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
`;

interface EpisodeIndexContext {
  readonly episode: CourseEpisodeRef;
  readonly manifest: EpisodeManifest;
  readonly shared: ReadonlyMap<string, string | undefined>;
  readonly hostIds: ReadonlySet<string>;
  readonly insert: ReturnType<DatabaseSync['prepare']>;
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
    const path = courseIndexPath(directory);
    this.newIndex = courseFileIdentity(path) === undefined;
    this.db = new DatabaseSync(path, { timeout: 0 });
    try {
      // 写事务提交后保持文件锁，避免两个主进程同时持有同一课程的可写索引。
      this.db.exec(COURSE_INDEX_DDL);
      this.identity = courseFileIdentity(path);
    } catch (error) {
      this.close();
      if (error instanceof Error && 'errcode' in error && error.errcode === 5)
        throw new Error('课程索引已被其他会话占用，请先关闭课程', { cause: error });
      throw error;
    }
  }

  /** 同一课程重开时检测缓存是否已被删除或替换。 */
  hasCurrentFile(): boolean {
    return (
      this.identity !== undefined &&
      this.identity === courseFileIdentity(courseIndexPath(this.directory))
    );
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
    if (!restoreScan || !this.newIndex) return;
    // 先判断原始路径范围，打开课程时不探测外部文件或其祖先。
    const files = [...this.filesToScan(courseDir, course)].filter((file) => {
      if (!isAbsolute(file)) return false;
      const rel = relative(courseDir, file);
      return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
    });
    if (files.length > 0) this.saveObservations(files, false);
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

  private indexClipProvenance(
    ctx: EpisodeIndexContext,
    clip: Clip,
    range: TickRange,
    needsReview: boolean,
  ): number {
    let unconfirmed = 0;
    for (const entry of clip.provenance) {
      if (
        entry.licenseStatus === 'unconfirmed' &&
        !(entry.source.kind === 'asset' && ctx.hostIds.has(entry.source.assetId))
      )
        unconfirmed++;
      const name = sourcePathName(sourceName(entry.source));
      const courseFile = sourceFile(this.directory, name);
      // 显式登记与 shared/ 按课程根解析，其余相对出处随独立课节移动。
      const resolvedFile =
        name.startsWith('shared/') || ctx.shared.has(courseFile)
          ? courseFile
          : sourceFile(ctx.manifest.directory, name);
      const file = 'file' in entry.source ? resolvedFile : null;
      ctx.insert.run(
        ctx.episode.id,
        ctx.episode.title,
        ctx.episode.relativeDir,
        clip.id,
        clip.title,
        range.startTick,
        range.endTick,
        entry.id,
        entry.source.kind,
        name,
        file,
        file === null ? null : posix.basename(name),
        file === null ? null : (entry.contentSha256 ?? ctx.shared.get(file) ?? null),
        JSON.stringify(entry.source),
        Number(needsReview),
      );
    }
    return unconfirmed;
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
    const hostIds = new Set(work?.assets.filter(isHostAsset).map((asset) => asset.id));
    const ctx: EpisodeIndexContext = {
      episode,
      manifest,
      shared,
      hostIds,
      insert: this.db.prepare(INSERT_PROVENANCE_SQL),
    };
    let durationTicks = 0;
    let needsReviewCount = 0;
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
      unconfirmedLicenseCount += this.indexClipProvenance(ctx, clip, range, needsReview);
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
