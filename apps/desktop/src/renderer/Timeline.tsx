import { useMemo, useRef, useState } from 'react';
import { useDrag } from '@use-gesture/react';
import { TimelineIcon } from '@hugeicons/core-free-icons';
import { TICKS_PER_SECOND, type TickRange } from '@linetest/contracts';
import {
  command,
  attachAnchor,
  splitAt,
  gestureCommand,
  markers,
  tickFrame,
  timecode,
  TRANSITIONS,
  type ClipView,
  type GestureMode,
  type Send,
  type Timing,
  type WorkView,
} from './workbench-model';
import { Icon } from './Controls';
import s from './Timeline.module.css';
import ui from './Workbench.module.css';

interface Props {
  view: WorkView;
  clip: ClipView | undefined;
  tick: number;
  seek: (frame: number) => void;
  select: (id: string, frame?: number) => void;
  send: Send;
}
interface TimelinePoint {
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
  select: Props['select'];
  send: Send;
}
function Strip({ clip, timing, duration, points, selected, editable, select, send }: StripProps) {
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
        {clip.locks.locked || clip.locks.elementIds.length ? '🔒 ' : ''}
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
/** 五种语义轨共用同一整数刻度标尺，横向缩放只影响显示比例。 */
export function Timeline({ view, clip, tick, seek, select, send }: Props) {
  const [zoom, setZoom] = useState(1),
    [anchorKey, setAnchorKey] = useState('');
  const span = Math.max(10 * TICKS_PER_SECOND, ...view.timeline.clips.map((c) => c.range.endTick));
  const timings = useMemo(
    () => new Map(view.timeline.clips.map((c) => [c.clipId, c])),
    [view.timeline],
  );
  const points = useMemo<TimelinePoint[]>(
    () =>
      view.work.tracks.flatMap((t) =>
        t.clips.flatMap((c) => {
          const time = timings.get(c.id);
          if (!time) return [];
          return [
            { owner: c.id, tick: time.range.startTick },
            { owner: c.id, tick: time.range.endTick },
            ...markers(c).map((m) => ({
              owner: c.id,
              tick: time.range.startTick + m.tick,
              cue: m.id,
              label: c.title + ' · ' + m.text,
            })),
          ];
        }),
      ),
    [view.work.tracks, timings],
  );
  const anchors = points.flatMap((p) =>
    p.owner !== clip?.id && p.cue && p.label
      ? [{ targetClipId: p.owner, cueId: p.cue, label: p.label }]
      : [],
  );
  const selectedAnchor =
    anchors.find((a) => JSON.stringify([a.targetClipId, a.cueId]) === anchorKey) ?? anchors[0];
  const editable = view.status === 'base' && clip && !clip.locks.locked,
    range = clip && timings.get(clip.id)?.range;
  const surface = useRef<HTMLDivElement>(null);
  const scrub = useDrag(
    ({ xy: [x] }) => {
      const box = surface.current?.getBoundingClientRect();
      if (box?.width) seek(tickFrame(((x - box.left) * span) / box.width, view.work.fps));
    },
    { pointer: { keys: false } },
  );
  const steps = Math.ceil(8 * zoom),
    step = Math.max(1, Math.ceil(span / steps / TICKS_PER_SECOND)) * TICKS_PER_SECOND;
  return (
    <section className={s.timeline} aria-label="多轨语义时间轴">
      <header>
        <h2>
          <Icon icon={TimelineIcon} />
          时间轴
        </h2>
        <label>
          缩放
          <input
            type="range"
            aria-label="时间轴缩放"
            min={1}
            max={8}
            step={0.25}
            value={zoom}
            onChange={(e) => setZoom(e.target.valueAsNumber)}
          />
        </label>
      </header>
      <div className={s.actions}>
        <button
          disabled={!editable || !range || tick <= range.startTick || tick >= range.endTick}
          onClick={() => clip && void send(splitAt(clip.id, tick, crypto.randomUUID()))}
        >
          在播放头切分
        </button>
        <select
          aria-label="词或节点"
          disabled={!editable || !anchors.length}
          value={
            selectedAnchor
              ? JSON.stringify([selectedAnchor.targetClipId, selectedAnchor.cueId])
              : ''
          }
          onChange={(e) => setAnchorKey(e.target.value)}
        >
          {!anchors.length && <option value="">暂无词锚点</option>}
          {anchors.map((a, i) => (
            <option key={i} value={JSON.stringify([a.targetClipId, a.cueId])}>
              {a.label}
            </option>
          ))}
        </select>
        <button
          disabled={!editable || !selectedAnchor}
          onClick={() =>
            clip &&
            selectedAnchor &&
            void send(attachAnchor(clip.id, selectedAnchor.targetClipId, selectedAnchor.cueId))
          }
        >
          挂靠词锚点
        </button>
        <button
          disabled={!editable}
          onClick={() => clip && void send(command({ type: 'remove_clip', clipId: clip.id }))}
        >
          删除片段
        </button>
      </div>
      <div className={s.scroller}>
        <div className={s.sheet} style={{ width: zoom * 100 + '%' }}>
          <div className={s.labels}>
            <small>轨道</small>
            {view.work.tracks.map((track) => (
              <strong key={track.id} data-kind={track.kind}>
                {track.title}
              </strong>
            ))}
          </div>
          <div ref={surface} className={s.surface}>
            <div {...scrub()} className={s.ruler} aria-label="时间标尺">
              {Array.from({ length: Math.ceil(span / step) }, (_, i) => (
                <small key={i} style={{ left: ((i * step) / span) * 100 + '%' }}>
                  {timecode(i * step).slice(0, 5)}
                </small>
              ))}
            </div>
            {view.work.tracks.map((track) => (
              <div className={s.lane} key={track.id} data-track={track.id} data-kind={track.kind}>
                {track.clips.map((c) => {
                  const t = timings.get(c.id);
                  return (
                    t && (
                      <Strip
                        key={c.id}
                        clip={c}
                        timing={t}
                        duration={span}
                        points={points}
                        editable={view.status === 'base'}
                        selected={c.id === clip?.id}
                        select={select}
                        send={send}
                      />
                    )
                  );
                })}
                {view.work.transitions.map((t) => {
                  const to = timings.get(t.toClipId);
                  return (
                    to?.trackId === track.id && (
                      <span
                        key={t.id}
                        className={s.transition}
                        style={{ left: (100 * to.range.startTick) / span + '%' }}
                      >
                        {TRANSITIONS[t.kind]}
                      </span>
                    )
                  );
                })}
              </div>
            ))}
            <div className={s.head} style={{ left: (100 * tick) / span + '%' }}>
              <button {...scrub()} aria-label="拖动播放头" />
            </div>
          </div>
        </div>
      </div>
      <footer className={ui.mono}>60,000 ticks/s</footer>
    </section>
  );
}
