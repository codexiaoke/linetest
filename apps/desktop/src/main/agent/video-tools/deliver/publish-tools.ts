import { type VideoToolInput } from '@linetest/contracts';
import { secToTicks, ticksToSec, cutWindows, resolveCut, timelineDuration } from '@linetest/core';
import { publishUnique, writePublishFile } from '../../../domains/export/index.js';
import type { ToolContext } from '../tool-context.js';

export { publishUnique, writePublishFile };

/** 章节秒数换算为主时间轴刻度。先映射到交付版再检查首章，不能把删掉的内容挂到下一段。 */
export function exportPublishTextTool(ctx: ToolContext, input: VideoToolInput<'export_work'>) {
  const { editor, work } = ctx;
  const { title, description, tags, cutId } = input;
  if (!title || !description || !tags || !input.chapters) throw new Error('缺少发布文案字段');
  const timeline = editor.domain.resolve(work);
  const total = timelineDuration(timeline);
  const windows = cutId ? cutWindows(resolveCut(work, cutId, timeline)) : undefined;
  let previous = -1;
  const chapters = input.chapters.map(({ atSec, title: chapterTitle }, index) => {
    const atTick = secToTicks(atSec);
    const segment = windows?.find((w) => w.startTick <= atTick && atTick < w.endTick);
    if (windows && !segment) throw new Error('章节「' + chapterTitle + '」不在精华版保留的区间内');
    const tick = segment ? segment.offsetTick + (atTick - segment.startTick) : atTick;
    if (index === 0 && tick !== 0) throw new Error('第一章必须从成片的 00:00 开始');
    if (atTick >= total) throw new Error('章节超出作品时长');
    const seconds = Math.floor(ticksToSec(tick));
    if (seconds <= previous) throw new Error('章节时间按秒取整后必须递增');
    previous = seconds;
    return (
      [Math.floor(seconds / 60), seconds % 60].map((n) => String(n).padStart(2, '0')).join(':') +
      ' ' +
      chapterTitle
    );
  });
  const hashtags = tags.map((tag) => (tag.startsWith('#') ? tag : '#' + tag)).join(' ');
  const text =
    [title, description, hashtags, chapters.join('\n')].filter(Boolean).join('\n\n') + '\n';
  ctx.request.throwIfAborted();
  const outputPath = writePublishFile({
    directory: editor.repo.directory,
    title: work.metadata.title,
    suffix: '发布文案',
    extension: 'txt',
    content: text,
  });
  return { outputPath };
}
