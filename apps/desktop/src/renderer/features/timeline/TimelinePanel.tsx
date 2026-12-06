import { useMemo, useRef, useState } from 'react';
import { useDrag } from '@use-gesture/react';
import { TimelineIcon } from '@hugeicons/core-free-icons';
import { TICKS_PER_SECOND } from '@linetest/contracts';
import {
  command,
  markers,
  tickFrame,
  TRANSITIONS,
  type ClipView,
  type Send,
  type WorkView,
} from '../../shared/model/workbench-view';
import { Icon } from '../../shared/ui';
import s from './TimelinePanel.module.css';
import ui from '../../shared/styles/primitives.module.css';
import { ClipStrip, type TimelinePoint } from './ClipStrip';
import { TimeRuler } from './TimeRuler';
import { attachAnchor, splitAt } from './timeline-snap';

interface Props {
  view: WorkView;
  clip: ClipView | undefined;
  tick: number;
  seek: (frame: number) => void;
  select: (id: string, frame?: number) => void;
  send: Send;
}
/** 五种语义轨共用同一整数刻度标尺，横向缩放只影响显示比例。 */
export function TimelinePanel({ view, clip, tick, seek, select, send }: Props) {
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
            <TimeRuler span={span} zoom={zoom} drag={scrub()} />
            {view.work.tracks.map((track) => (
              <div className={s.lane} key={track.id} data-track={track.id} data-kind={track.kind}>
                {track.clips.map((c) => {
                  const t = timings.get(c.id);
                  return (
                    t && (
                      <ClipStrip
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
