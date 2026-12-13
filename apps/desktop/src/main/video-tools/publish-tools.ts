import { mkdirSync } from 'node:fs';
import { extname } from 'node:path';
import { ExportBranches, TICKS_PER_SECOND } from '@linetest/contracts';
import { cutWindows, resolveCut, timelineDuration } from '@linetest/core';
import { workPath } from '../acp-policy.js';
import { createFileAtomic } from '../atomic-fs.js';
import { safeExportTitle } from '../export-path.js';
import type { ToolContext } from './tool-context.js';

/** 发布时才独占默认文件名。原子创建撞名后重试，同一作品并发导出也不会覆盖。 */
export function publishUnique(target: string, create: (path: string) => void) {
  const ext = extname(target);
  const stem = target.slice(0, -ext.length);
  for (let i = 1; ; i++) {
    const suffix = ext === '.mp4' ? ' (' + i + ')' : '-' + i;
    const path = i === 1 ? target : stem + suffix + ext;
    try {
      create(path);
      return path;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
    }
  }
}

/** 只接受宿主生成的后缀。回执返回实际发布的相对路径。 */
export function writePublishFile(
  directory: string,
  title: string,
  suffix: string,
  extension: 'txt' | 'png',
  content: string | Buffer,
) {
  mkdirSync(workPath(directory, 'exports'), { recursive: true });
  const target = 'exports/' + safeExportTitle(title) + '-' + suffix + '.' + extension;
  return publishUnique(target, (path) => createFileAtomic(workPath(directory, path), content));
}

/** 章节输入沿用主时间轴刻度。先映射到交付版再检查首章，不能把删掉的内容挂到下一段。 */
export function exportPublishTextTool(
  ctx: ToolContext,
  input: ReturnType<typeof ExportBranches.publish_text.input.parse>,
) {
  const { editor, work } = ctx;
  const { title, description, tags, cutId } = input;
  const timeline = editor.domain.resolve(work);
  const total = timelineDuration(timeline);
  const windows = cutId ? cutWindows(resolveCut(work, cutId, timeline)) : undefined;
  let previous = -1;
  const chapters = input.chapters.map(({ atTick, title }, index) => {
    const segment = windows?.find((w) => w.startTick <= atTick && atTick < w.endTick);
    if (windows && !segment) throw new Error('章节「' + title + '」不在精华版保留的区间内');
    const tick = segment ? segment.offsetTick + (atTick - segment.startTick) : atTick;
    if (index === 0 && tick !== 0) throw new Error('第一章必须从成片的 00:00 开始');
    if (atTick >= total) throw new Error('章节超出作品时长');
    const seconds = Math.floor(tick / TICKS_PER_SECOND);
    if (seconds <= previous) throw new Error('章节时间按秒取整后必须递增');
    previous = seconds;
    return (
      [Math.floor(seconds / 60), seconds % 60].map((n) => String(n).padStart(2, '0')).join(':') +
      ' ' +
      title
    );
  });
  const hashtags = tags.map((tag) => (tag.startsWith('#') ? tag : '#' + tag)).join(' ');
  const text =
    [title, description, hashtags, chapters.join('\n')].filter(Boolean).join('\n\n') + '\n';
  ctx.request.throwIfAborted();
  const outputPath = writePublishFile(
    editor.repo.directory,
    work.metadata.title,
    '发布文案',
    'txt',
    text,
  );
  return ExportBranches.publish_text.output.parse({ outputPath });
}
