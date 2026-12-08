import { extname, resolve } from 'node:path';
import { TICKS_PER_SECOND, type WorkDocument } from '@linetest/contracts';
import { resolveTimeline } from '@linetest/core';
import { safeExportTitle } from './export-path.js';
import { workPath } from './acp-policy.js';
import { writeFileAtomic } from './atomic-fs.js';

type Format = 'srt' | 'vtt';
function timecode(ms: number, format: Format) {
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor(ms / 60_000) % 60;
  const seconds = Math.floor(ms / 1000) % 60;
  return (
    [hours, minutes, seconds].map((unit) => String(unit).padStart(2, '0')).join(':') +
    (format === 'srt' ? ',' : '.') +
    String(ms % 1000).padStart(3, '0')
  );
}

function plainSubtitle(text: string) {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .trim()
    .replace(/\n\s*\n/g, '\n');
}

/** 导出当前采用的人声候选。仅显式开启双语时附上副行，极短片段也至少保留一毫秒。 */
export function exportSubtitles(
  work: WorkDocument,
  directory: string,
  format: Format,
  outputPath?: string,
  options?: { bilingual?: boolean | undefined },
) {
  const textByClip = new Map<string, string>();
  for (const track of work.tracks.filter((t) => t.kind === 'voice')) {
    for (const clip of track.clips) {
      const payload = clip.takes.find((take) => take.id === clip.activeTakeId)?.payload;
      if (payload?.kind !== 'narration') continue;
      const main = plainSubtitle(payload.text);
      if (!main) continue;
      const secondary =
        options?.bilingual === true ? plainSubtitle(payload.secondaryText ?? '') : '';
      textByClip.set(clip.id, secondary ? main + '\n' + secondary : main);
    }
  }
  const cues = resolveTimeline(work)
    .clips.filter((clip) => textByClip.has(clip.clipId))
    .sort((a, b) => a.range.startTick - b.range.startTick)
    .map(({ clipId, range }, index) => {
      const start = Math.round(range.startTick * (1000 / TICKS_PER_SECOND));
      const end = Math.max(start + 1, Math.round(range.endTick * (1000 / TICKS_PER_SECOND)));
      let text = textByClip.get(clipId) ?? '';
      if (format === 'vtt')
        text = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
      return (
        (format === 'srt' ? String(index + 1) + '\n' : '') +
        timecode(start, format) +
        ' --> ' +
        timecode(end, format) +
        '\n' +
        text +
        '\n'
      );
    });
  const title = safeExportTitle(work.metadata.title);
  const file = outputPath ? resolve(outputPath) : workPath(directory, title + '.' + format);
  if (extname(file).toLowerCase() !== '.' + format)
    throw new Error('字幕文件后缀必须是 .' + format);
  writeFileAtomic(file, (format === 'vtt' ? 'WEBVTT\n\n' : '') + cues.join('\n'));
  return file;
}
