import {
  TICKS_PER_SECOND,
  type TickRange,
  type Track,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import type { ClipView } from '../../shared/model';
import type { Card } from './card-responses';

export type ReviewView = WorkbenchSnapshot['view'] | undefined;

/** 按时间轴绝对刻度向下取整，避免把临近切点的画面标到下一秒。 */
export function reviewTime(ticks: number): string {
  const seconds = Math.floor(ticks / TICKS_PER_SECOND);
  const minutes = Math.floor(seconds / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  const prefix = minutes < 60 ? minutes : `${Math.floor(minutes / 60)}:${pad(minutes % 60)}`;
  return `${prefix}:${pad(seconds % 60)}`;
}

export function reviewRange(range: TickRange): string {
  return `${reviewTime(range.startTick)}–${reviewTime(range.endTick)}`;
}

/** 自由填写的标题有时就是文件路径或内部编号，不能再把它当作对象名称。 */
export function displayName(text: string | undefined, id?: string): string {
  const name = text?.trim();
  if (!name || name === id || /[/\\]|\btake\b/i.test(name)) return '';
  if (
    /\b(?:add|set|remove|update|switch|trim|move|split|propose|inspect|read|search|get|withdraw)_[a-z_]+\b/i.test(
      name,
    )
  )
    return '';
  if (
    /\b(?:clip|track|take|effect|transition|annotation|asset|scene)[-_][\w-]+|[a-f\d]{8}-[a-f\d]{4}-/i.test(
      name,
    )
  )
    return '';
  return name.replaceAll('候选版本', '版本').replaceAll('候选', '版本');
}

export function trackName(track?: Pick<Track, 'title' | 'kind'>): string {
  if (!track) return '指定轨道';
  if (track.kind === 'audio') {
    if (/音效|sfx/i.test(track.title) && !/音乐|底乐/.test(track.title)) return '音效';
    if (/音乐|底乐|配乐|bgm/i.test(track.title) && !track.title.includes('音效')) return '底乐';
    return '音频';
  }
  return { main: '主画面', overlay: '叠加', cue: '字幕', voice: '人声' }[track.kind];
}

/** 挂靠片段以宿主解析后的位置为准。已删除的历史对象没有可靠位置时只说明对象类型。 */
export function clipTarget(id: string, view: ReviewView, added?: ClipView) {
  const work = view?.status !== 'empty' ? view?.work : undefined;
  const track = work?.tracks.find((t) => t.clips.some((clip) => clip.id === id));
  const index = track?.clips.findIndex((clip) => clip.id === id) ?? -1;
  const clip = track?.clips[index] ?? added;
  const timing =
    view?.status !== 'empty' ? view?.timeline.clips.find((c) => c.clipId === id) : undefined;
  const range = timing?.range ?? clip?.range;
  const title = displayName(clip?.title, id);
  let name = '这段内容';
  if (title) name = `「${title}」`;
  else if (range) {
    const position = index >= 0 ? `${trackName(track)}第 ${index + 1} 段` : '片段';
    name = `${position}（${reviewTime(range.startTick)}）`;
  }
  const time = title && range ? reviewRange(range) : '';
  return { clip, name, time, timed: time ? `${name} ${time}` : name };
}

export function assetName(id: unknown, view: ReviewView): string {
  const asset = view?.status !== 'empty' ? view?.work.assets.find((a) => a.id === id) : undefined;
  const file = asset?.location.path.split(/[/\\]/).at(-1);
  if (!asset || !file || file.startsWith(asset.id + '.')) return '素材';
  const name = displayName(file, asset.id);
  return name ? `素材「${name}」` : '素材';
}

/** 仅翻译卡内下拉选项的可见文字，选择和回传继续使用宿主给定的值。 */
export function optionLabel(
  field: string | number | undefined,
  value: string,
  index: number,
  view: ReviewView,
  command: Card['commands'][number] | undefined,
): string {
  const fallback = `选项 ${index + 1}`;
  if (field === 'trackId') {
    const track =
      view?.status !== 'empty' ? view?.work.tracks.find((t) => t.id === value) : undefined;
    return track ? trackName(track) : fallback;
  }
  if (field === 'takeId' || field === 'activeTakeId') {
    const clip = command && 'clipId' in command ? clipTarget(command.clipId, view).clip : undefined;
    return (
      displayName(clip?.takes.find((t) => t.id === value)?.label, value) || `版本 ${index + 1}`
    );
  }
  if (field === 'assetId') return assetName(value, view);
  if (typeof field === 'string' && /clipId$/i.test(field)) return clipTarget(value, view).timed;
  if (typeof field === 'string' && /^(?:id|effectId|annotationId|transitionId)$/.test(field))
    return fallback;
  return displayName(value) || fallback;
}
