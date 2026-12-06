import { useState, useRef } from 'react';
import { LockIcon } from '@hugeicons/core-free-icons';
import { Icon } from '../../shared/ui';
import { useDrag } from '@use-gesture/react';
import type { TickRange } from '@linetest/contracts';
import { type ClipView, type Timing, type Send, command, markers } from '../../shared/model';
import { gestureCommand, type GestureMode } from './timeline-snap';
import s from './ClipStrip.module.css';
export interface TimelinePoint {
  owner: string;
  tick: number;
  cue?: string;
  label?: string;
}
interface StripProps {
  clip: ClipView;
  timing: Timing;
  duration: number;
  points: readonly TimelinePoint[];
  selected: boolean;
  editable: boolean;
  select: (id: string, frame?: number) => void;
  send: Send;
}
export function ClipStrip({
  clip,
  timing,
  duration,
  points,
  selected,
  editable,
  select,
  send,
}: StripProps) {
  const [draft, setDraft] = useState<TickRange | null>(null);
  const start = useRef<{ mode: GestureMode; width: number; targets: number[] } | null>(null);
  const bind = useDrag(
    ({ event, first, last, canceled, movement: [dx], xy: [x, y], tap }) => {
      if (first) {
        const el = event.currentTarget;
        if (!(el instanceof HTMLElement)) return;
        const edge = event.target instanceof HTMLElement ? event.target.dataset.edge : undefined;
        const mode = edge === 'left' || edge === 'right' ? edge : 'move';
        start.current = {
          mode,
          width: el.parentElement?.getBoundingClientRect().width ?? 0,
          targets: points.filter((p) => p.owner !== clip.id).map((p) => p.tick),
        };
      }
      const gesture = start.current;
      if (!gesture?.width) return;
      if (last && tap) {
        select(clip.id, timing.startFrame);
        start.current = null;
        return;
      }
      if (!editable || clip.locks.locked || canceled) {
        setDraft(null);
        if (last) start.current = null;
        return;
      }
      const trackId = last
        ? document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-track]')?.dataset.track
        : undefined;
      const cmd = gestureCommand(
        gesture.mode,
        timing,
        (dx * duration) / gesture.width,
        gesture.targets,
        (7 * duration) / gesture.width,
        trackId ?? timing.trackId,
      );
      const range =
        cmd.type === 'trim_clip'
          ? cmd.range
          : cmd.type === 'move_clip'
            ? {
                startTick: cmd.startTick,
                endTick: cmd.startTick + timing.range.endTick - timing.range.startTick,
              }
            : timing.range;
      // 拖动中只画片段的临时位置；释放时提交一次绝对刻度，取消手势则丢弃草稿。
      if (last) {
        start.current = null;
        setDraft(null);
        select(clip.id);
        if (
          (trackId && trackId !== timing.trackId) ||
          range.startTick !== timing.range.startTick ||
          range.endTick !== timing.range.endTick
        )
          void send(command(cmd));
      } else setDraft(range);
    },
    { filterTaps: true, threshold: 0, pointer: { keys: false } },
  );
  const range = draft ?? timing.range;
  return (
    <div
      {...bind()}
      className={s.strip}
      data-selected={selected}
      style={{
        left: (100 * range.startTick) / duration + '%',
        width: (100 * (range.endTick - range.startTick)) / duration + '%',
      }}
      role="button"
      tabIndex={0}
      aria-label={clip.title || clip.id}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          select(clip.id, timing.startFrame);
        }
      }}
    >
      <span className={s.edge} data-edge="left" />
      <b>
        {(clip.locks.locked || clip.locks.elementIds.length > 0) && (
          <Icon icon={LockIcon} size={11} />
        )}
        {clip.title || clip.id}
      </b>
      <small>{clip.takes.length} 版</small>
      {clip.anchor && <em>↳ {clip.anchor.cueId}</em>}
      {markers(clip).map((m, i) => (
        <i
          key={i}
          title={m.text}
          style={{ left: (100 * m.tick) / (timing.range.endTick - timing.range.startTick) + '%' }}
        />
      ))}
      <span className={s.edge} data-edge="right" />
    </div>
  );
}
