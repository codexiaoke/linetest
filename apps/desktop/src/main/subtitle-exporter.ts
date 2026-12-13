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
import { createFileAtomic, writeFileAtomic } from './atomic-fs.js';
import { exportAspectRatio } from './cut-export.js';
import { publishUnique } from './video-tools/publish-tools.js';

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
  const aspectRatio = exportAspectRatio(work, options?.cut, options?.aspectRatio);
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

/** 导出当前采用的人声候选。复用画面分屏规则，仅显式开启双语时附上对应屏副行。 */
export function exportSubtitles(
  work: WorkDocument,
  directory: string,
  format: Format,
  outputPath?: string,
  options?: SubtitleOptions,
) {
  const title = safeExportTitle(work.metadata.title);
  const file = outputPath ? resolve(outputPath) : workPath(directory, title + '.' + format);
  return writeSubtitleCues(collectSubtitleCues(work, options), format, file, !outputPath).file;
}

/** 相邻字幕共用同一毫秒边界。切点残句量化后不足一毫秒时跳过，序号与回执仅计实际写出的字幕。 */
export function writeSubtitleCues(
  cues: readonly SubtitleCue[],
  format: Format,
  file: string,
  exclusive: boolean,
) {
  if (extname(file).toLowerCase() !== '.' + format)
    throw new Error('字幕文件后缀必须是 .' + format);
  const lines: string[] = [];
  for (const cue of cues) {
    const start = Math.round(cue.startTick / (TICKS_PER_SECOND / 1000));
    const end = Math.round(cue.endTick / (TICKS_PER_SECOND / 1000));
    if (end <= start) continue;
    let text = cue.text;
    if (format === 'vtt')
      text = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    lines.push(
      (format === 'srt' ? String(lines.length + 1) + '\n' : '') +
        timecode(start, format) +
        ' --> ' +
        timecode(end, format) +
        '\n' +
        text +
        '\n',
    );
  }
  const text = (format === 'vtt' ? 'WEBVTT\n\n' : '') + lines.join('\n');
  if (exclusive) file = publishUnique(file, (path) => createFileAtomic(path, text));
  else writeFileAtomic(file, text);
  return { file, cueCount: lines.length };
}
