import { isDeepStrictEqual } from 'node:util';
import {
  AcpSessionSchema,
  ChatMessageSchema,
  WorkbenchSnapshotSchema,
  type AcpSession,
  type CourseSnapshot,
  type SpeechProfileSummary,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import {
  authorizedFoldersStamp,
  summarizeAuthorizedFolders,
  type WorkEditor,
} from '../domains/work/index.js';
import type { OpenWork, WorkbenchHostContext } from './types.js';
import { workRunning } from './work-runtime-pool.js';

type Fields = Partial<Record<keyof WorkbenchSnapshot, unknown>>;
const shape = WorkbenchSnapshotSchema.in.shape;
const keys = Object.keys(shape) as (keyof WorkbenchSnapshot)[];
const sessionHeader = AcpSessionSchema.omit({ messages: true });
const caches = new WeakMap<WorkbenchHostContext, SnapshotCache>();
const REFRESH_MS = 8_000;

/** 每项只保留最近一组依赖，切换作品后不累积旧作品或会话。 */
function latest<T>() {
  let previous: { inputs: readonly unknown[]; value: T } | undefined;
  return (inputs: readonly unknown[], read: () => T) => {
    const last = previous;
    if (
      last &&
      inputs.length === last.inputs.length &&
      inputs.every((v, i) => v === last.inputs[i])
    )
      return last.value;
    const value = read();
    previous = { inputs, value };
    return value;
  };
}

type Preview = Extract<ReturnType<WorkEditor['view']>, { status: 'preview' }>;

class SnapshotCache {
  readonly baseDuration = latest<number>();
  readonly preview = latest<Preview & { baseDurationTicks: number }>();
  readonly cover = latest<boolean>();
  readonly speechProfiles = latest<SpeechProfileSummary[]>();
  private readonly course = latest<CourseSnapshot | null>();
  private refreshCourseAt = 0;
  private readonly reviewMessages = latest<AcpSession['messages']>();
  private previous?: { sources: Fields & { session: AcpSession }; snapshot: WorkbenchSnapshot };
  folders?: {
    directory: string;
    library: string | undefined;
    stamp: string | undefined;
    expires: number;
    summaries: ReturnType<typeof summarizeAuthorizedFolders>;
  };

  /** 课节可在前后台编辑。外部清单变化或暂时不可读的索引，在空闲后有机会重新核验。 */
  courseSnapshot(ctx: WorkbenchHostContext, read: () => CourseSnapshot | null) {
    const opened = [ctx.current, ...ctx.pool.values()];
    const works = opened.map((work) => work?.editor.repo.work);
    if (Date.now() >= this.refreshCourseAt && !opened.some((work) => work && workRunning(work)))
      this.refreshCourseAt = Date.now() + REFRESH_MS;
    return this.course(
      [ctx.course, ctx.course.snapshotRevision, this.refreshCourseAt, ...works],
      read,
    );
  }

  /** 每次只检查清单元数据。文件夹内文件的自然变化在空闲时刷新，主动授权变更不等待。 */
  authorizedFolders(opened: OpenWork, library: string | undefined) {
    const directory = opened.editor.repo.directory;
    const stamp = authorizedFoldersStamp(directory);
    const last = this.folders;
    if (
      last &&
      last.directory === directory &&
      last.library === library &&
      last.stamp === stamp &&
      (Date.now() < last.expires || workRunning(opened))
    )
      return last.summaries;
    const summaries = summarizeAuthorizedFolders(directory, library);
    this.folders = { directory, library, stamp, expires: Date.now() + REFRESH_MS, summaries };
    return summaries;
  }

  /** 消息列表会原位追加或替换单条消息。保存各条引用，避免导出进度重复投影审阅版本。 */
  session(editor: WorkEditor) {
    const state = editor.log.state;
    const messages = this.reviewMessages(
      [editor.repo.work, state.activeConversationId, ...state.messages],
      () => editor.reviewSession().messages,
    );
    return { ...state, messages };
  }

  /** 头部按会话契约校验，流式替换只重新校验变动消息，保留已冻结的历史消息。 */
  private parseSession(source: AcpSession) {
    const { messages, ...header } = source;
    const previous = this.previous?.snapshot.session;
    const last = this.previous?.sources.session;
    const values =
      last?.messages === messages && previous
        ? previous.messages
        : messages.map((message, index) => {
            const prior = previous?.messages[index];
            return prior && (message === last?.messages[index] || isDeepStrictEqual(message, prior))
              ? prior
              : ChatMessageSchema.parse(message);
          });
    if (previous && isDeepStrictEqual({ ...header, messages: previous.messages }, previous))
      return values === previous.messages ? previous : { ...previous, messages: values };
    return { ...sessionHeader.parse(header), messages: values };
  }

  /** 原契约是严格对象再接深冻结。逐字段执行同一个 Schema（包括缺省值），整次成功后才替换缓存。 */
  parse(sources: Fields & { session: AcpSession }): WorkbenchSnapshot {
    const result: Fields = {};
    const last = this.previous;
    for (const key of keys) {
      const input = sources[key];
      const prior = last?.snapshot[key];
      let value: unknown;
      if (key === 'session') value = this.parseSession(sources.session);
      else if (last && this.unchanged(key, input, prior)) value = prior;
      else value = shape[key].parse(input);
      if (value !== undefined || Object.hasOwn(sources, key)) result[key] = value;
    }
    // 复用契约的 freezeTree，它会跳过已冻结的子树。永远不冻结宿主的可变原件。
    const snapshot = WorkbenchSnapshotSchema.out.parse(result);
    this.previous = { sources, snapshot };
    return snapshot;
  }

  private unchanged(key: keyof WorkbenchSnapshot, input: unknown, prior: unknown) {
    if (input === undefined) return this.previous?.sources[key] === undefined;
    // 正式作品、试看、目录及队列按引用替换。动态服务可能每次新建摘要或原位更新，应与只读副本比较。
    if (
      key === 'templates' ||
      key === 'view' ||
      key === 'jobs' ||
      key === 'course' ||
      key === 'authorizedFolders'
    )
      return input === this.previous?.sources[key];
    return isDeepStrictEqual(input, prior);
  }
}

/** 同一宿主的订阅和主动取快照共享缓存，宿主释放时无需单独销毁。 */
export function snapshotCache(ctx: WorkbenchHostContext) {
  const cached = caches.get(ctx);
  if (cached) return cached;
  const cache = new SnapshotCache();
  caches.set(ctx, cache);
  return cache;
}

/** 重复授权同一目录也可能带来新素材；切换作品或全局库时旧摘要一并失效。 */
export function invalidateAuthorizedFolders(ctx: WorkbenchHostContext) {
  const cache = caches.get(ctx);
  if (cache) delete cache.folders;
}
