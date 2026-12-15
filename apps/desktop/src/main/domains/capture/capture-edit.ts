import { randomUUID } from 'node:crypto';
import {
  CLICK_ZOOM_ID_PREFIX,
  createMediaClip,
  type AssetRecord,
  type CaptureEvents,
  type CaptureClick,
  type EffectSpec,
  type MediaPayload,
  type TickRange,
  type Track,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import type { WorkEditorCommandPort } from '../../infra/editor-ports.js';
import { registeredCaptureEvents } from './capture-events.js';

/** 录屏完成后入库与可选入轨参数。 */
export interface InsertCaptureOptions {
  asset: AssetRecord;
  events: CaptureEvents;
  title: string;
  insertAtTick?: number | undefined;
  autoCursor: boolean;
  autoZoom: boolean;
}

/** 点击已映射到片段局部刻度，录制直接入轨与导演制卡共用同一段推近节奏。 */
export function clickZooms(clicks: CaptureClick[], duration: number): EffectSpec[] {
  const ordered = [...clicks].sort((a, b) => a.tick - b.tick);
  const zooms: EffectSpec[] = [];
  for (let i = 0; i < ordered.length;) {
    const first = ordered[i++];
    if (!first || first.tick >= duration) break;
    const endTick = Math.min(duration, first.tick + 84_000);
    let x = first.x,
      y = first.y,
      count = 1;
    // 同一次推近中忽略远处的跳点，邻近连击合并为一个稳定中心。
    while (i < ordered.length) {
      const next = ordered[i];
      if (!next || next.tick >= endTick) break;
      i++;
      if (Math.hypot(next.x - first.x, next.y - first.y) <= 0.15) {
        x += next.x;
        y += next.y;
        count++;
      }
    }
    const size = 0.1;
    const axis = (sum: number) => Math.max(0, Math.min(1 - size, sum / count - size / 2));
    zooms.push({
      id: CLICK_ZOOM_ID_PREFIX + randomUUID(),
      kind: 'zoom',
      scale: 1.35,
      range: { startTick: first.tick, endTick },
      region: { x: axis(x), y: axis(y), width: size, height: size },
    });
  }
  return zooms;
}

/** 默认只登记录制原件；显式指定入点时才将原件与带特效的片段一次入栈。 */
export function insertCapture(editor: WorkEditorCommandPort, options: InsertCaptureOptions) {
  const { asset, events, title, insertAtTick, autoCursor, autoZoom } = options;
  if (insertAtTick === undefined) {
    editor.command([{ type: 'register_asset', asset }]);
    return;
  }
  const work = editor.repo.work;
  const track = work.tracks.find((t) => t.kind === 'main');
  if (!track || !asset.durationTicks) throw new Error('缺少主画面轨或录制时长');
  const duration = asset.durationTicks;
  const clip = createMediaClip({
    asset,
    title,
    startTick: insertAtTick,
    id: randomUUID(),
    takeId: randomUUID(),
  });
  const media = clip.takes[0]?.payload;
  if (media?.kind === 'media') media.sourceRange = { startTick: 0, endTick: duration };
  if (autoCursor)
    clip.effects.push({
      id: randomUUID(),
      kind: 'cursor',
      smoothing: 0.6,
      showClicks: true,
      range: { startTick: 0, endTick: duration },
    });
  if (autoZoom) clip.effects.push(...clickZooms(events.clicks, duration));
  editor.command([
    { type: 'register_asset', asset },
    { type: 'add_clip', trackId: track.id, clip },
  ]);
  return clip.id;
}

function resolveSourceWindow(
  media: MediaPayload,
  visible: TickRange,
  duration: number | undefined,
  speed: number,
): TickRange {
  const origin = media.implicitPlaybackOrigin;
  if (!origin && media.sourceRange) return media.sourceRange;
  const fallbackTicks = Math.ceil(
    (origin?.durationTicks ?? visible.endTick - visible.startTick) * speed,
  );
  return { startTick: 0, endTick: duration ?? fallbackTicks };
}

function mergeTickRanges(ranges: readonly TickRange[]): TickRange[] {
  const merged: TickRange[] = [];
  for (const cut of [...ranges].sort((a, b) => a.startTick - b.startTick)) {
    const previous = merged.at(-1);
    if (previous && cut.startTick <= previous.endTick)
      previous.endTick = Math.max(previous.endTick, cut.endTick);
    else merged.push({ ...cut });
  }
  return merged;
}

// seek 与播放求值都从绝对源刻度换算。旧片段可能仍以初次播放窗口保存取段偏移。
function timelineIdleRanges(
  media: MediaPayload,
  visible: TickRange,
  duration: number | undefined,
  spans: TickRange[],
) {
  const playback = media.playback;
  if (playback?.mode === 'freeze' || playback?.loop)
    throw new Error('定格或循环片段没有唯一的原片取段，无法裁剪等待');
  const speed = playback?.speed ?? 1;
  const originOffset = media.implicitPlaybackOrigin?.offsetTicks ?? 0;
  const source = resolveSourceWindow(media, visible, duration, speed);
  const at = (tick: number) => {
    const distance = playback?.reverse ? source.endTick - tick : tick - source.startTick;
    return visible.startTick + Math.ceil(distance / speed) - originOffset;
  };
  const cuts: TickRange[] = [];
  for (const span of spans) {
    const from = Math.max(source.startTick, span.startTick);
    const to = Math.min(source.endTick, span.endTick);
    if (to <= from) continue;
    const first = at(from);
    const last = at(to);
    const startTick = Math.max(visible.startTick, Math.min(first, last));
    const endTick = Math.min(visible.endTick, Math.max(first, last));
    if (startTick < endTick) cuts.push({ startTick, endTick });
  }
  return mergeTickRanges(cuts);
}

function resolveCaptureTrimTarget(work: WorkDocument, clipId: string) {
  const track = work.tracks.find((t) => t.clips.some((c) => c.id === clipId));
  const clip = track?.clips.find((c) => c.id === clipId);
  if (!clip || !track) throw new Error('找不到待裁剪片段');
  if (clip.locks.locked || clip.locks.elementIds.length)
    throw new Error('片段受定稿锁保护，无法裁剪等待');
  const media = clip.takes.find((t) => t.id === clip.activeTakeId)?.payload;
  const asset =
    media?.kind === 'media' ? work.assets.find((a) => a.id === media.assetId) : undefined;
  if (!asset || media?.kind !== 'media') throw new Error('请选中录制素材片段');
  return { track, clip, media, asset };
}

function buildIdleTrimCommands(
  track: Track,
  clipId: string,
  visible: TickRange,
  ranges: readonly TickRange[],
): WorkCommand[] {
  const commands: WorkCommand[] = [];
  const moves: WorkCommand[] = [];
  let end = visible.endTick;
  // 标准主轨 remove_clip 自带后续片段补位；其他轨道没有补位，显式将保留段移到连续位置。
  let removed = ranges.reduce((sum, range) => sum + range.endTick - range.startTick, 0);
  for (const cut of ranges.toReversed()) {
    if (cut.endTick < end) {
      const id = randomUUID();
      commands.push({ type: 'split_clip', clipId, newClipId: id, atTick: cut.endTick });
      if (track.kind !== 'main') {
        moves.push({
          type: 'move_clip',
          clipId: id,
          trackId: track.id,
          startTick: cut.endTick - removed,
        });
      }
    }
    removed -= cut.endTick - cut.startTick;
    const idleId = cut.startTick === visible.startTick ? clipId : randomUUID();
    if (idleId !== clipId)
      commands.push({ type: 'split_clip', clipId, newClipId: idleId, atTick: cut.startTick });
    commands.push({ type: 'remove_clip', clipId: idleId });
    end = cut.startTick;
  }
  return [...commands, ...moves];
}

/** 把原片等待区间与当前取段相交，合并相邻/重叠区间，再从尾部切除，避免后面的切点漂移。 */
export async function planCaptureIdleTrim(
  editor: WorkEditorCommandPort,
  clipId: string,
  signal?: AbortSignal,
  work = editor.repo.work,
) {
  const accepted = editor.repo.work;
  const { track, clip, media, asset } = resolveCaptureTrimTarget(work, clipId);
  const { idleSpans } = await registeredCaptureEvents(editor.repo.directory, asset);
  signal?.throwIfAborted();
  if (editor.repo.work !== accepted) throw new Error('读取等待区间时作品已更新，请重试');
  if (!idleSpans.length) return { commands: [], trimmedSpanCount: 0 };
  const visible =
    editor.domain.resolve(work).clips.find((item) => item.clipId === clipId)?.range ?? clip.range;
  const ranges = timelineIdleRanges(media, visible, asset.durationTicks, idleSpans);
  return {
    commands: buildIdleTrimCommands(track, clipId, visible, ranges),
    trimmedSpanCount: ranges.length,
  };
}

/** 创作者的直接裁剪入口与 ACP 复用同一份裁剪计划。 */
export async function trimCaptureIdles(editor: WorkEditorCommandPort, clipId: string) {
  const work = editor.repo.work;
  const { commands } = await planCaptureIdleTrim(editor, clipId);
  if (editor.repo.work !== work) throw new Error('读取等待区间时作品已更新，请重试');
  if (commands.length) editor.command(commands);
}
