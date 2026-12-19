import { TICKS_PER_SECOND, type TransitionSpec, type WorkCommand } from '@linetest/contracts';
import { transitionWindow } from '@linetest/scene-runtime';
import { tickFrame, type Timing, type WorkView } from '../../../shared/model';
import type { TimelineFps, TimelinePoint } from './timeline-types';

/** 徽标仍标记接缝，色带和循环试看以实际画面窗口为准。长转场必须能从头看到尾。 */
export function transitionPreview(
  transition: TransitionSpec,
  from: Timing | undefined,
  to: Timing,
  view: { fps: TimelineFps; span: number },
) {
  const seamTick = from
    ? Math.round((from.range.endTick + to.range.startTick) / 2)
    : to.range.startTick;
  const window = transitionWindow(transition, from, to, view.fps);
  const duration = window ? window.endTick - window.startTick : 0;
  const center = window ? window.startTick + Math.round(duration / 2) : seamTick;
  const radius = Math.max(Math.round(TICKS_PER_SECOND * 0.6), Math.ceil(duration / 2));
  return {
    seamTick,
    window,
    startFrame: tickFrame(Math.max(0, center - radius), view.fps),
    endFrame: tickFrame(Math.min(view.span, center + radius), view.fps),
  };
}

/** 将鼠标横坐标换算为刻度；开启吸附时同时比对目标起止点与词节点。 */
export function snapClientXToTick(input: {
  clientX: number;
  box: DOMRect | undefined;
  span: number;
  fallbackTick: number;
  snapEnabled: boolean;
  points: readonly TimelinePoint[];
  durationTicks: number;
}): number {
  const { clientX, box, span, fallbackTick, snapEnabled, points, durationTicks } = input;
  if (!box?.width) return fallbackTick;
  const raw = Math.max(0, Math.round(((clientX - box.left) * span) / box.width));
  if (!snapEnabled) return raw;
  const tolerance = (7 * span) / box.width;
  let nearest = raw;
  let best = Infinity;
  for (const p of points) {
    for (const candidate of [p.tick, p.tick - durationTicks]) {
      const dist = Math.abs(candidate - raw);
      if (candidate >= 0 && dist <= tolerance && dist < best) {
        nearest = candidate;
        best = dist;
      }
    }
  }
  return nearest;
}

/** 找出轨道上离当前鼠标 X 最近的未锁定相邻片段接缝，供转场拖放自动居中吸附。 */
export function findNearestTrackSeam(input: {
  view: WorkView;
  trackId: string;
  clientX: number;
  box: DOMRect | undefined;
  span: number;
}): { from: Timing; to: Timing; seamTick: number } | undefined {
  const { view, trackId, clientX, box, span } = input;
  if (!box?.width) return undefined;
  const mouseTick = Math.max(0, Math.round(((clientX - box.left) * span) / box.width));
  const sameTrack = view.timeline.clips
    .filter((c) => c.trackId === trackId)
    .sort((a, b) => a.range.startTick - b.range.startTick);
  const track = view.work.tracks.find((t) => t.id === trackId);
  if (!track || sameTrack.length < 2) return undefined;

  let best: { from: Timing; to: Timing; seamTick: number } | undefined;
  let bestDist = Infinity;
  for (let i = 0; i < sameTrack.length - 1; i++) {
    const from = sameTrack[i];
    const to = sameTrack[i + 1];
    if (!from || !to || to.range.startTick > from.range.endTick) continue;
    const fromClip = track.clips.find((c) => c.id === from.clipId);
    const toClip = track.clips.find((c) => c.id === to.clipId);
    if (!fromClip || !toClip || fromClip.locks.locked || toClip.locks.locked) continue;
    const seamTick = Math.round((from.range.endTick + to.range.startTick) / 2);
    const dist = Math.abs(seamTick - mouseTick);
    if (dist < bestDist) {
      bestDist = dist;
      best = { from, to, seamTick };
    }
  }
  return best;
}

/** 为指定接缝构建新增或更新转场的命令，时长自动钳位到前后两段较短者以内。 */
export function buildTransitionCommand(input: {
  view: WorkView;
  timings: ReadonlyMap<string, Timing>;
  fromClipId: string;
  toClipId: string;
  kind: TransitionSpec['kind'];
}): WorkCommand {
  const { view, timings, fromClipId, toClipId, kind } = input;
  const from = timings.get(fromClipId);
  const to = timings.get(toClipId);
  const existing = view.work.transitions.find(
    (t) => t.fromClipId === fromClipId && t.toClipId === toClipId,
  );
  const defaultDuration = Math.round(TICKS_PER_SECOND * 0.5);
  const durationTicks =
    kind === 'cut'
      ? 0
      : Math.min(
          defaultDuration,
          from ? from.range.endTick - from.range.startTick : defaultDuration,
          to ? to.range.endTick - to.range.startTick : defaultDuration,
        );
  if (existing) {
    return { type: 'update_transition', transition: { ...existing, kind, durationTicks } };
  }
  return {
    type: 'add_transition',
    transition: {
      id: 'tr-' + crypto.randomUUID().slice(0, 8),
      fromClipId,
      toClipId,
      kind,
      durationTicks,
    },
  };
}
