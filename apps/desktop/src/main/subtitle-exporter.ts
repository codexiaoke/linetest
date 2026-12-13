import { extname, resolve } from 'node:path';
import {
  TICKS_PER_SECOND,
  type AspectRatio,
  type NarrationPayload,
  type WorkCut,
  type WorkDocument,
} from '@linetest/contracts';
import { cutWindows, resolveTimeline } from '@linetest/core';
import { paginateSubtitle } from '@linetest/scene-runtime';
import { safeExportTitle } from './export-path.js';
import { workPath } from './acp-policy.js';
import { writeFileAtomic } from './atomic-fs.js';

type Format = 'srt' | 'vtt';
type SubtitleOptions = {
  bilingual?: boolean | undefined;
  aspectRatio?: AspectRatio | undefined;
  cut?: WorkCut | undefined;
};

/** 单条已分屏、待格式化落盘的外挂字幕条目。 */
export interface SubtitleCue {
  readonly startTick: number;
  readonly endTick: number;
  readonly text: string;
}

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

/** 复用 `scene-runtime` 分屏纯函数生成外挂字幕条目，确保 SRT/VTT 与画面分屏和双语切分逐屏一致。 */
export function collectSubtitleCues(work: WorkDocument, options?: SubtitleOptions): SubtitleCue[] {
  const narrationByClip = new Map<string, NarrationPayload>();
  for (const track of work.tracks.filter((t) => t.kind === 'voice')) {
    for (const clip of track.clips) {
      const payload = clip.takes.find((take) => take.id === clip.activeTakeId)?.payload;
      if (payload?.kind !== 'narration') continue;
      if (!plainSubtitle(payload.text)) continue;
      narrationByClip.set(clip.id, payload);
    }
  }
  const aspectRatio = options?.aspectRatio ?? options?.cut?.aspectRatio ?? work.aspectRatio;
  const bilingual = options?.bilingual === true;
  const cues: SubtitleCue[] = [];
  for (const { clipId, range } of resolveTimeline(work)
    .clips.filter((clip) => narrationByClip.has(clip.clipId))
    .sort((a, b) => a.range.startTick - b.range.startTick)) {
    const payload = narrationByClip.get(clipId);
    if (!payload) continue;
    const pages = paginateSubtitle({
      text: payload.text,
      secondaryText: bilingual ? payload.secondaryText : undefined,
      words: payload.words,
      startTick: range.startTick,
      endTick: range.endTick,
      aspectRatio,
    });
    for (const page of pages) {
      const main = plainSubtitle(page.text);
      if (!main) continue;
      const secondary = bilingual ? plainSubtitle(page.secondaryText ?? '') : '';
      cues.push({
        startTick: page.startTick,
        endTick: page.endTick,
        text: secondary ? main + '\n' + secondary : main,
      });
    }
  }
  if (!options?.cut) return cues;
  // 先在原片分屏，后按清单取交集；跨切点的一屏字幕在两段分别出现。
  return cutWindows(options.cut).flatMap(({ startTick, endTick, offsetTick }) =>
    cues.flatMap((cue) => {
      const start = Math.max(cue.startTick, startTick);
      const end = Math.min(cue.endTick, endTick);
      return end > start
        ? [
            {
              text: cue.text,
              startTick: offsetTick + (start - startTick),
              endTick: offsetTick + (end - startTick),
            },
          ]
        : [];
    }),
  );
}

/** 导出当前采用的人声候选。复用画面分屏规则，仅显式开启双语时附上对应屏副行，极短片段也至少保留一毫秒。 */
export function exportSubtitles(
  work: WorkDocument,
  directory: string,
  format: Format,
  outputPath?: string,
  options?: SubtitleOptions,
) {
  const cues = collectSubtitleCues(work, options).map((cue, index) => {
    const start = Math.round(cue.startTick * (1000 / TICKS_PER_SECOND));
    const end = Math.max(start + 1, Math.round(cue.endTick * (1000 / TICKS_PER_SECOND)));
    let text = cue.text;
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
