import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import {
  CourseDocumentSchema,
  CourseEpisodeRefSchema,
  SafeRelativeDirSchema,
  WorkDocumentSchema,
  type CourseDocument,
  type CourseEpisodeRef,
  type CourseStyleTemplate,
  type WorkDocument,
} from '@linetest/contracts';
import { workPath } from '../../../infra/acp-policy.js';
import { createFileAtomic, writeFileAtomic } from '../../../infra/atomic-fs.js';
import { coreDomain } from '../../../infra/ports.js';
import { sha256 } from '../../../infra/media/scene-files.js';
import { WorkRepository } from './work-repository.js';

const COURSE_MANIFEST = 'linetest-course.json';

function courseDirectory(directory: string) {
  const root = resolve(directory);
  if (!lstatSync(root).isDirectory()) throw new Error('课程目录必须是真实目录');
  return realpathSync.native(root);
}

/** 管理路径必须留在课程根内的原始位置。允许缺失的末端以供创建，拒绝链接和特殊文件。 */
export function coursePath(courseDir: string, relativePath: string): string {
  if (!relativePath || isAbsolute(relativePath) || /[\\:\0]/.test(relativePath))
    throw new Error('课程路径越界');
  const path = workPath(courseDirectory(courseDir), relativePath);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))
    throw new Error('课程路径必须指向真实目录或独立普通文件');
  return path;
}

/** 用同一描述符核对文件类型与链接数，读取时拒绝末端替换成软链接或特殊文件。 */
export function openCourseFile(path: string): number {
  const expected = lstatSync(path, { bigint: true });
  if (!expected.isFile() || expected.nlink !== 1n) throw new Error('只能读取独立普通文件');
  const fd = openSync(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (
      !stat.isFile() ||
      stat.nlink !== 1n ||
      stat.dev !== expected.dev ||
      stat.ino !== expected.ino
    )
      throw new Error('读取期间文件已变化');
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function readManifest(path: string) {
  const fd = openCourseFile(path);
  try {
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

function episodeRelativeDir(relativeDir: string) {
  const name = SafeRelativeDirSchema.parse(relativeDir);
  if (['shared', COURSE_MANIFEST].includes(name.toLowerCase()))
    throw new Error('课节不能使用课程保留路径');
  return name;
}

/** 课节必须是课程直属的真实目录；缺失的目录或清单交给索引统计处理。 */
export function courseEpisodeDirectory(courseDir: string, relativeDir: string): string {
  const path = coursePath(courseDir, episodeRelativeDir(relativeDir));
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error('课节路径必须是目录');
  return path;
}

/** 只读解析单集事实源，课程索引无需取得课节写锁或打开其 SQLite。 */
export function readCourseEpisodeWork(manifest: string): WorkDocument {
  return WorkDocumentSchema.parse(JSON.parse(readManifest(manifest).toString('utf8')));
}

/** 新课程使用单集默认画幅、主题与帧率，或使用显式传入的模板。 */
export interface CreateCourseInput {
  title: string;
  description?: string | undefined;
  styleTemplate?: CourseStyleTemplate | undefined;
  sharedSources?: CourseDocument['sharedSources'] | undefined;
}

/** 缺省目录由课节顺序和标题生成；显式关闭继承时使用标准单集默认值。 */
export interface CreateCourseEpisodeInput {
  title: string;
  relativeDir?: string | undefined;
  summary?: string | undefined;
  inheritStyle?: boolean | undefined;
}

function workStyle({ visualTheme, aspectRatio, fps }: WorkDocument | CourseStyleTemplate) {
  return { visualTheme, aspectRatio, fps };
}

/** 课程只绑定风格包，不改变单集创作指导；旧课程没有绑定时保留原上下文，包括字段缺省。 */
function applyCourseStyle(work: WorkDocument, style: CourseStyleTemplate): WorkDocument {
  const next = { ...work, ...workStyle(style) };
  if (style.styleKitId)
    next.templateContext = { ...work.templateContext, styleKitId: style.styleKitId };
  return next;
}

/** 管理课程清单，课节仍由标准单集仓库负责写入与独占锁。 */
export class CourseRepository {
  private constructor(
    readonly directory: string,
    private document: CourseDocument,
    private manifestDigest: string,
  ) {}

  /** 首次发布采用独占原子创建，重复创建不会覆盖原课程。 */
  static create(directory: string, input: CreateCourseInput): CourseRepository {
    const now = new Date().toISOString();
    const course = CourseDocumentSchema.parse({
      schemaVersion: 1,
      metadata: {
        id: randomUUID(),
        title: input.title,
        createdAt: now,
        updatedAt: now,
        ...(input.description === undefined ? {} : { description: input.description }),
      },
      styleTemplate: input.styleTemplate ?? workStyle(coreDomain.create(input.title, '16:9')),
      sharedSources: input.sharedSources,
      episodes: [],
    });
    mkdirSync(directory, { recursive: true });
    const root = courseDirectory(directory);
    const manifest = coursePath(root, COURSE_MANIFEST);
    if (lstatSync(manifest, { throwIfNoEntry: false })) throw new Error('目录已有课程，请打开课程');
    mkdirSync(coursePath(root, 'shared'), { recursive: true });
    mkdirSync(coursePath(root, '.linetest-course'), { recursive: true, mode: 0o700 });
    const bytes = JSON.stringify(course, null, 2);
    createFileAtomic(manifest, bytes);
    return new CourseRepository(root, course, sha256(bytes));
  }

  /** 课程清单是事实源，缺失的索引目录由 CourseIndexDb 重建。 */
  static open(directory: string): CourseRepository {
    const root = courseDirectory(directory);
    const manifest = coursePath(root, COURSE_MANIFEST);
    // 选错文件夹是常见操作，给出明确原因，不让系统读文件错误变成笼统的失败提示。
    if (!lstatSync(manifest, { throwIfNoEntry: false })) throw new Error('目录缺少课程清单');
    const bytes = readManifest(manifest);
    const course = CourseDocumentSchema.parse(JSON.parse(bytes.toString('utf8')));
    return new CourseRepository(root, course, sha256(bytes));
  }

  /** 返回清单副本，调用方通过 save 提交更新。 */
  get course(): CourseDocument {
    return structuredClone(this.document);
  }

  private checkManifest() {
    const path = coursePath(this.directory, COURSE_MANIFEST);
    if (sha256(readManifest(path)) !== this.manifestDigest)
      throw new Error('课程清单已被外部修改，请重新打开课程');
    return path;
  }

  /** 原子替换是提交点；外部改过的清单不会被旧版本覆盖。 */
  save(course: CourseDocument): void {
    const next = CourseDocumentSchema.parse(course);
    next.metadata.updatedAt = new Date().toISOString();
    for (const episode of next.episodes)
      courseEpisodeDirectory(this.directory, episode.relativeDir);
    const path = this.checkManifest();
    const bytes = JSON.stringify(next, null, 2);
    writeFileAtomic(path, bytes, { beforeRename: () => this.checkManifest() });
    this.document = next;
    this.manifestDigest = sha256(bytes);
  }

  private nextDirectory(title: string, order: number) {
    const slug =
      title
        .normalize('NFC')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48)
        .replace(/-+$/g, '') || 'episode';
    const registered = new Set(
      this.document.episodes.map((episode) => episode.relativeDir.toLowerCase()),
    );
    for (let number = order + 1; ; number++) {
      const name = String(number).padStart(2, '0') + '-' + slug;
      if (
        !registered.has(name) &&
        !lstatSync(coursePath(this.directory, name), { throwIfNoEntry: false })
      )
        return name;
    }
  }

  /** 先独占创建完整单集，再登记到课程。提交失败时只清理本次新建的目录。 */
  createEpisode(input: CreateCourseEpisodeInput): CourseEpisodeRef {
    this.checkManifest();
    const initial = coreDomain.create(input.title, '16:9');
    const work =
      input.inheritStyle === false
        ? initial
        : applyCourseStyle(initial, this.document.styleTemplate);
    const order = this.document.episodes.reduce(
      (next, episode) => Math.max(next, episode.order + 1),
      0,
    );
    const episode = CourseEpisodeRefSchema.parse({
      id: work.metadata.id,
      title: input.title,
      relativeDir: input.relativeDir ?? this.nextDirectory(input.title, order),
      order,
      ...(input.summary === undefined ? {} : { summary: input.summary }),
    });
    const directory = courseEpisodeDirectory(this.directory, episode.relativeDir);
    if (
      this.document.episodes.some(
        (item) => item.relativeDir.toLowerCase() === episode.relativeDir.toLowerCase(),
      )
    )
      throw new Error('课节目录已登记');
    mkdirSync(directory, { mode: 0o700 });
    const created = lstatSync(directory, { bigint: true });
    try {
      WorkRepository.create(directory, work).close();
      this.save({ ...this.document, episodes: [...this.document.episodes, episode] });
      return episode;
    } catch (error) {
      const current = lstatSync(directory, { bigint: true, throwIfNoEntry: false });
      if (current?.isDirectory() && current.dev === created.dev && current.ino === created.ino)
        rmSync(directory, { recursive: true });
      throw error;
    }
  }

  /** 未登记或路径不安全时拒绝解析；已登记但暂时缺失的课节仍有预期路径。 */
  resolveEpisodeDirectory(episodeId: string): string {
    const episode = this.document.episodes.find(({ id }) => id === episodeId);
    if (!episode) throw new Error('课程未登记该课节');
    return courseEpisodeDirectory(this.directory, episode.relativeDir);
  }

  private episodeManifest(episodeId: string) {
    const directory = this.resolveEpisodeDirectory(episodeId);
    return coursePath(directory, 'linetest.json');
  }

  /** 从单集读取三个成片字段，保留模板独有的声音、片头片尾等设置。 */
  saveStyleTemplateFromEpisode(episodeId: string): CourseStyleTemplate {
    const work = readCourseEpisodeWork(this.episodeManifest(episodeId));
    this.save({
      ...this.document,
      styleTemplate: { ...this.document.styleTemplate, ...workStyle(work) },
    });
    return this.course.styleTemplate;
  }

  /** 已打开的课节复用调用方持有的写锁，其他课节借用单集仓库并及时关闭。 */
  applyStyleTemplateToEpisode(
    episodeId: string,
    openWork?: WorkRepository,
    editOpenWork?: (work: WorkDocument) => void,
  ): void {
    const directory = this.resolveEpisodeDirectory(episodeId);
    this.episodeManifest(episodeId);
    if (openWork && openWork.directory !== directory) throw new Error('已打开作品与目标课节不符');
    const repository = openWork ?? WorkRepository.open(directory);
    try {
      const work = repository.work;
      // 画幅、主题与帧率会影响所有画面，包括定稿元素，因此两条保存路径在这里统一拦截。
      if (
        work.tracks.some(({ clips }) =>
          clips.some(({ locks }) => locks.locked || locks.elementIds.length > 0),
        )
      )
        throw new Error('该课节包含已定稿片段，同步课程风格会改变成片画面，请先手动解锁或另存课节');
      const next = applyCourseStyle(work, this.document.styleTemplate);
      if (openWork && editOpenWork) editOpenWork(next);
      else repository.save(next);
    } finally {
      if (!openWork) repository.close();
    }
  }
}
