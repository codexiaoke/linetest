import { Button, Icon, Select, Slider } from '../../shared/ui';
import { useMemo, useRef, useState } from 'react';
import { useDrag } from '@use-gesture/react';
import { MagnetIcon, TimelineIcon } from '@hugeicons/core-free-icons';
import { TICKS_PER_SECOND } from '@linetest/contracts';
import {
  activeTake,
  command,
  markers,
  tickFrame,
  TRANSITIONS,
  type ClipView,
  type Send,
  type WorkView,
} from '../../shared/model';

import { useCaptureEvents } from '../../shared/state';
import s from './TimelinePanel.module.css';
import { ClipStrip, type TimelinePoint } from './ClipStrip';
import { TimeRuler } from './TimeRuler';
import { attachAnchor, splitAt } from './timeline-snap';

const TRACK_LABELS = {
  main: '主画',
  overlay: '叠加',
  cue: '提示',
  voice: '旁白',
  audio: '音频',
} as const;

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
    [snapEnabled, setSnapEnabled] = useState(true),
    [anchorKey, setAnchorKey] = useState('');
  const span = Math.max(10 * TICKS_PER_SECOND, ...view.timeline.clips.map((c) => c.range.endTick));
  const timings = useMemo(
    () => new Map(view.timeline.clips.map((c) => [c.clipId, c])),
    [view.timeline],
  );
  const assets = useMemo(
    () => new Map(view.work.assets.map((asset) => [asset.id, asset])),
    [view.work.assets],
  );
  const payload = clip && activeTake(clip)?.payload;
  const asset = payload?.kind === 'media' ? assets.get(payload.assetId) : undefined;
  const selectedAssets = useMemo(() => (asset ? [asset] : []), [asset]);
  const events = useCaptureEvents(selectedAssets);
  const idleCount = asset ? events.get(asset.id)?.idleSpans.length : 0;
  const points = useMemo<TimelinePoint[]>(
    () =>
      view.work.tracks.flatMap((t, trackIndex) =>
        t.clips.flatMap((c) => {
          const time = timings.get(c.id);
          if (!time) return [];
          return [
            { owner: c.id, trackIndex, tick: time.range.startTick },
            { owner: c.id, trackIndex, tick: time.range.endTick },
            ...markers(c).map((m) => ({
              owner: c.id,
              trackIndex,
              tick: time.range.startTick + m.tick,
              cue: m.id,
              label: (c.title || c.id) + ' · ' + m.text,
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
        <h2 title="时间轴" aria-label="时间轴">
          <Icon icon={TimelineIcon} />
        </h2>
        {clip && (
          <div className={s.actions} role="group" aria-label="片段操作">
            <Button
              disabled={!editable || !range || tick <= range.startTick || tick >= range.endTick}
              onClick={() => clip && void send(splitAt(clip.id, tick, crypto.randomUUID()))}
            >
              切分
            </Button>
            {Boolean(idleCount) && (
              <Button
                size="xs"
                disabled={!editable || clip.locks.elementIds.length > 0}
                onClick={() => void send({ type: 'trim_capture_idles', clipId: clip.id })}
              >
                裁剪等待 ({idleCount})
              </Button>
            )}
            <Select
              aria-label="词锚点"
              disabled={!editable || !anchors.length}
              value={
                selectedAnchor
                  ? JSON.stringify([selectedAnchor.targetClipId, selectedAnchor.cueId])
                  : ''
              }
              onChange={setAnchorKey}
              options={
                anchors.length
                  ? anchors.map((a) => ({
                      value: JSON.stringify([a.targetClipId, a.cueId]),
                      label: a.label,
                    }))
                  : [{ value: '', label: '暂无词锚点' }]
              }
            />
            <Button
              disabled={!editable || !selectedAnchor}
              onClick={() =>
                clip &&
                selectedAnchor &&
                void send(attachAnchor(clip.id, selectedAnchor.targetClipId, selectedAnchor.cueId))
              }
            >
              挂靠
            </Button>
            <Button
              disabled={!editable}
              onClick={() => clip && void send(command({ type: 'remove_clip', clipId: clip.id }))}
            >
              删除
            </Button>
          </div>
        )}
        <div className={s.zoom}>
          <Button
            size="xs"
            aria-pressed={snapEnabled}
            title="吸附到片段边缘和词节点"
            onClick={() => setSnapEnabled(!snapEnabled)}
          >
            <Icon icon={MagnetIcon} size={14} />
            吸附
          </Button>
          <span>缩放</span>
          <Slider
            aria-label="时间轴缩放"
            min={1}
            max={8}
            step={0.25}
            value={zoom}
            onChange={setZoom}
          />
        </div>
      </header>
      <div className={s.scroller}>
        <div className={s.sheet} style={{ width: zoom * 100 + '%' }}>
          <div className={s.labels}>
            <small>轨道</small>
            {view.work.tracks.map((track) => (
              <strong key={track.id} data-kind={track.kind} title={track.title}>
                {TRACK_LABELS[track.kind]}
              </strong>
            ))}
          </div>
          <div ref={surface} className={s.surface}>
            <TimeRuler span={span} zoom={zoom} drag={scrub()} />
            {view.work.tracks.map((track, trackIndex) => (
              <div className={s.lane} key={track.id} data-track={track.id} data-kind={track.kind}>
                {track.clips.map((c) => {
                  const t = timings.get(c.id);
                  const payload = activeTake(c)?.payload;
                  const asset =
                    (track.kind === 'audio' || track.kind === 'voice') &&
                    (payload?.kind === 'media' || payload?.kind === 'narration') &&
                    payload.assetId
                      ? assets.get(payload.assetId)
                      : undefined;
                  return (
                    t && (
                      <ClipStrip
                        key={c.id}
                        clip={c}
                        audioAsset={asset}
                        timing={t}
                        duration={span}
                        points={points}
                        trackIndex={trackIndex}
                        snapEnabled={snapEnabled}
                        anchorLost={view.timeline.unresolved.some((u) => u.clipId === c.id)}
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
              <Button {...scrub()} aria-label="拖动播放头" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
