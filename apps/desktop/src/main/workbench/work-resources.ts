import { existsSync, lstatSync, readdirSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { isUntitledWorkDirName, UNTITLED_WORK_TITLE, type JobRecord } from '@linetest/contracts';
import { clearHtmlLayoutsForScope, type exportWorkToMp4 } from '../domains/export/index.js';
import { allocateWorkDirectory } from '../infra/config/projects-directory.js';
import { resolveProjectsDirectory } from './snapshot.js';
import type { OpenWork, WorkbenchHostContext } from './types.js';
import { workRunning } from './work-runtime-pool.js';

const SCAFFOLD_TOP_ENTRIES = new Set([
  'linetest.json',
  '.linetest',
  '.DS_Store',
  'scenes',
  'assets',
  'snapshots',
  'exports',
]);
const SCAFFOLD_SUBDIRS = ['scenes', 'assets', 'snapshots', 'exports'] as const;

interface PlaceholderSettleInfo {
  readonly directory: string;
  readonly title: string;
  readonly isUntouchedEmpty: boolean;
}

function hasStoredHistory(work: OpenWork): boolean {
  try {
    return work.editor.repo.listSnapshots().length > 0 || work.editor.repo.index.jobs().length > 0;
  } catch {
    // 索引异常时按非空保守处理，避免误删。
    return true;
  }
}

function hasWorkContent(work: OpenWork): boolean {
  const doc = work.editor.repo.work;
  const log = work.editor.log.state;
  const hasDocItems =
    doc.tracks.some((track) => track.clips.length > 0) ||
    doc.assets.length > 0 ||
    doc.annotations.length > 0 ||
    Boolean(doc.variables?.length) ||
    Boolean(doc.cuts?.length);
  const hasMessages =
    log.messages.length > 0 || log.conversations.some((conv) => conv.messageCount > 0);
  return hasDocItems || hasMessages || hasStoredHistory(work);
}

function collectPlaceholderSettleInfo(work: OpenWork): PlaceholderSettleInfo | undefined {
  if (work.episodeId || work.editor.repo.requiresReopen) return undefined;
  const doc = work.editor.repo.work;
  const title = doc.metadata.title.trim();
  const isUntouchedEmpty =
    title === UNTITLED_WORK_TITLE && doc.metadata.titleSource === 'prompt' && !hasWorkContent(work);
  return { directory: work.workDirectory, title, isUntouchedEmpty };
}

function hasAnyUserFileInTree(dir: string): boolean {
  for (const name of readdirSync(dir)) {
    if (name === '.DS_Store') continue;
    const full = join(dir, name);
    const stat = lstatSync(full);
    if (!stat.isDirectory()) return true;
    if (hasAnyUserFileInTree(full)) return true;
  }
  return false;
}

function isScaffoldOnlyDirectory(realDir: string): boolean {
  for (const name of readdirSync(realDir)) {
    if (!SCAFFOLD_TOP_ENTRIES.has(name)) return false;
  }
  for (const sub of SCAFFOLD_SUBDIRS) {
    const full = join(realDir, sub);
    if (existsSync(full) && hasAnyUserFileInTree(full)) return false;
  }
  return true;
}

function updateRecentWorkPath(
  ctx: WorkbenchHostContext,
  oldPaths: ReadonlySet<string>,
  replacement?: { readonly path: string; readonly title: string },
) {
  const { recentWorks } = ctx.preferences;
  if (!recentWorks.some((item) => oldPaths.has(item.path))) return;
  const next = replacement
    ? recentWorks.map((item) =>
        oldPaths.has(item.path)
          ? { ...item, path: replacement.path, title: replacement.title }
          : item,
      )
    : recentWorks.filter((item) => !oldPaths.has(item.path));
  ctx.writeConfig({ ...ctx.preferences, recentWorks: next });
}

/**
 * 仅在 SQLite、写锁与 ACP 全部释放后整理默认作品库内的 `未命名作品(-N)` 占位目录：
 * - 已有正式/派生片名时原子重命名为对应目录并同步 recentWorks 路径；
 * - 全空且未动过时自动删除空壳目录并从 recentWorks 移除，不触碰用户手动选定的目录或含外部文件的目录。
 */
function settlePlaceholderDirectory(ctx: WorkbenchHostContext, info: PlaceholderSettleInfo) {
  const projectsRoot = resolveProjectsDirectory(ctx.preferences);
  if (!projectsRoot || !existsSync(projectsRoot) || !existsSync(info.directory)) return;
  try {
    const realRoot = realpathSync.native(projectsRoot);
    const realDir = realpathSync.native(info.directory);
    if (dirname(realDir) !== realRoot || !isUntitledWorkDirName(basename(realDir))) return;
    const oldPaths = new Set([info.directory, realDir]);
    if (info.isUntouchedEmpty) {
      if (!isScaffoldOnlyDirectory(realDir)) return;
      rmSync(realDir, { recursive: true, force: true });
      updateRecentWorkPath(ctx, oldPaths);
      return;
    }
    if (!info.title || info.title === UNTITLED_WORK_TITLE) return;
    const targetDir = allocateWorkDirectory(realRoot, info.title);
    if (basename(targetDir) === basename(realDir) || isUntitledWorkDirName(basename(targetDir)))
      return;
    renameSync(realDir, targetDir);
    updateRecentWorkPath(ctx, oldPaths, { path: targetDir, title: info.title });
  } catch (error) {
    console.warn('整理占位作品目录失败，保留原目录：', error);
  }
}

/** 导演和手动导出共用全局并发额度。等待取消后的编码器清理完毕，才能释放作品锁。 */
export function scheduledExport(
  ctx: WorkbenchHostContext,
  work: OpenWork,
): typeof exportWorkToMp4 | undefined {
  const run = ctx.options.exportWork;
  if (!run) return;
  return (document, directory, preset, options) => {
    const task = ctx.scheduler.run(
      'ffmpeg',
      ctx.pool.get(work.workDirectory) ? 'background' : 'foreground',
      options.signal,
      () => run(document, directory, preset, options),
    );
    work.exports.add(task);
    return task.finally(() => work.exports.delete(task));
  };
}

/** 监听器为空时也不能漏掉防休眠租约；不同作品分别持有、按目录去重。 */
export function notifyWork(ctx: WorkbenchHostContext, work: OpenWork, job?: JobRecord) {
  if (work.disposed || ctx.closed) return;
  ctx.pool.refresh(work, job);
  if (workRunning(work)) ctx.powerSave?.acquire(work.workDirectory);
  else ctx.powerSave?.release(work.workDirectory);
  ctx.broadcast();
}

/** 只有真正离开运行池才中止资源。关闭队列的同步终态仍在 SQLite 关闭前落盘。 */
export async function disposeWork(ctx: WorkbenchHostContext, work: OpenWork) {
  if (work.disposed) return;
  work.disposed = true;
  let settleInfo: PlaceholderSettleInfo | undefined;
  try {
    work.mediaSession.clearAllProxyTransientRetryTimers();
    work.media.abort();
    work.queue.close();
    for (const timer of work.subagentWakeTimers?.values() ?? []) clearTimeout(timer);
    work.subagentWakeTimers?.clear();
    for (const run of work.assistantRuns?.values() ?? []) {
      work.subagentDelivery?.set(run.id, 'disposed');
      run.cancel.abort();
    }
    const results = await Promise.allSettled([
      work.analysis.settled(),
      work.capture.cancel(),
      work.acp.close(),
      ...Array.from(work.assistantRuns?.values() ?? [], (task) => task.done),
      Promise.allSettled(work.exports),
    ]);
    const failure = results.find((r) => r.status === 'rejected');
    if (failure) throw failure.reason;
  } finally {
    settleInfo = collectPlaceholderSettleInfo(work);
    clearHtmlLayoutsForScope(work.editor.repo.directory);
    work.editor.repo.close();
    if (settleInfo) settlePlaceholderDirectory(ctx, settleInfo);
    ctx.powerSave?.release(work.workDirectory);
    ctx.coverRevision++;
  }
}

/** 退出和整课切换均先取出句柄，再并行回收，单个作品异常不能遗留其他作品锁。 */
export async function disposeBackground(ctx: WorkbenchHostContext, works: OpenWork[]) {
  const results = await Promise.allSettled(
    works.map(async (work) => {
      if (ctx.pool.take(work.workDirectory) === work) await disposeWork(ctx, work);
    }),
  );
  const failure = results.find((r) => r.status === 'rejected');
  if (failure) throw failure.reason;
}
