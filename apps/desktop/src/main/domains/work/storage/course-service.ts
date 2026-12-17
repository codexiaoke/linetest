import {
  CourseSnapshotSchema,
  type CourseEpisodeRef,
  type CourseSnapshot,
  type WorkDocument,
} from '@linetest/contracts';
import {
  CourseIndexDb,
  type CourseProvenanceQuery,
  type CourseProvenanceScan,
} from './course-index-db.js';
import {
  CourseRepository,
  type CreateCourseEpisodeInput,
  type CreateCourseInput,
} from './course-repository.js';
import type { WorkRepository } from './work-repository.js';

interface OpenCourse {
  repository: CourseRepository;
  index: CourseIndexDb;
  activeEpisodeId: string | null;
}

/** 主进程持有当前课程的清单、索引连接和课节选择；单集编辑仍归工作台管理。 */
export class CourseService {
  private current: OpenCourse | undefined;
  private revision = 0;

  constructor(private readonly configPath?: string) {}

  get activeEpisodeId() {
    return this.current?.activeEpisodeId ?? null;
  }

  /** 仅用于工作台广播失效；主动读取 snapshot() 仍会核验外部清单和索引。 */
  get snapshotRevision() {
    return this.revision;
  }

  /** 创建并打开课程，返回可直接交给工作台的快照。 */
  createCourse(directory: string, input: CreateCourseInput): CourseSnapshot {
    return this.activate(CourseRepository.create(directory, input));
  }

  /** 打开时重建统计和出处；失败时保留原有课程会话。 */
  openCourse(directory: string): CourseSnapshot {
    return this.activate(CourseRepository.open(directory), true);
  }

  private activate(repository: CourseRepository, restoreScan = false): CourseSnapshot {
    if (
      this.current?.repository.directory === repository.directory &&
      !this.current.index.hasCurrentFile()
    )
      this.closeCourse();
    const previous = this.current;
    const sameDirectory = previous?.repository.directory === repository.directory;
    const index = sameDirectory
      ? previous.index
      : new CourseIndexDb(repository.directory, this.configPath);
    const next: OpenCourse = { repository, index, activeEpisodeId: null };
    try {
      index.rebuildFromCourse(
        repository.directory,
        repository.course,
        restoreScan && !sameDirectory,
      );
      const snapshot = this.readSnapshot(next);
      if (!sameDirectory) previous?.index.close();
      this.current = next;
      this.revision++;
      return snapshot;
    } catch (error) {
      if (!sameDirectory) index.close();
      throw error;
    }
  }

  /** 关闭课程索引，清除当前课节；工作台单集仓库由调用方关闭。 */
  closeCourse(): void {
    this.current?.index.close();
    this.current = undefined;
    this.revision++;
  }

  /** 默认继承课程主题和风格包；调用方成功打开单集后可再设置为当前课节。 */
  createEpisode(input: CreateCourseEpisodeInput): CourseEpisodeRef {
    const episode = this.requireCourse().repository.createEpisode(input);
    this.revision++;
    return episode;
  }

  /** 工作台可先解析路径、打开单集，再提交当前课节选择。 */
  resolveEpisodeDirectory(episodeId: string): string {
    return this.requireCourse().repository.resolveEpisodeDirectory(episodeId);
  }

  /** 只允许选择已登记课节；传 null 清除选择并保留课程。 */
  setActiveEpisode(episodeId: string | null): void {
    const current = this.requireCourse();
    if (episodeId !== null) current.repository.resolveEpisodeDirectory(episodeId);
    current.activeEpisodeId = episodeId;
    this.revision++;
  }

  /** 同步主题与风格包共用单集写锁和定稿检查；缺省目标为当前课节。 */
  applyStyleToEpisode(
    episodeId?: string,
    openWork?: WorkRepository,
    editOpenWork?: (work: WorkDocument) => void,
  ): void {
    const current = this.requireCourse();
    current.repository.applyStyleTemplateToEpisode(
      this.targetEpisode(current, episodeId),
      openWork,
      editOpenWork,
    );
    this.revision++;
  }

  /** 从目标课节保存课程模板；缺省目标为当前课节。 */
  saveStyleFromEpisode(episodeId?: string): void {
    const current = this.requireCourse();
    current.repository.saveStyleTemplateFromEpisode(this.targetEpisode(current, episodeId));
    this.revision++;
  }

  private targetEpisode(current: OpenCourse, episodeId: string | undefined): string {
    const target = episodeId ?? current.activeEpisodeId;
    if (target === null) throw new Error('请先选择课节');
    return target;
  }

  /** 核对源文件并更新聚合索引，返回可用于跨集跳转的过期出处。 */
  scanProvenance(): CourseProvenanceScan {
    const { repository, index } = this.requireCourse();
    const scan = index.scanSourceChanges(repository.directory, repository.course);
    this.revision++;
    return scan;
  }

  /** 按最新的单集清单查找出处，不重新读取源码或数据内容。 */
  queryProvenance(query: CourseProvenanceQuery = {}) {
    const { repository, index } = this.requireCourse();
    index.refreshFromCourse(repository.directory, repository.course);
    this.revision++;
    return index.queryProvenance(query);
  }

  /** 无打开课程时返回 null；快照由契约校验并递归冻结。 */
  snapshot(): CourseSnapshot | null {
    return this.current ? this.readSnapshot(this.current) : null;
  }

  private readSnapshot({ repository, index, activeEpisodeId }: OpenCourse): CourseSnapshot {
    const course = repository.course;
    index.refreshFromCourse(repository.directory, course);
    const lastScannedAt = index.lastScannedAt();
    return CourseSnapshotSchema.parse({
      courseDirectory: repository.directory,
      course,
      activeEpisodeId,
      episodes: index.episodeStatuses(),
      staleHits: index.queryProvenance({ onlyStale: true }),
      ...(lastScannedAt === undefined ? {} : { lastScannedAt }),
    });
  }

  private requireCourse(): OpenCourse {
    if (!this.current) throw new Error('请先打开课程');
    return this.current;
  }
}
