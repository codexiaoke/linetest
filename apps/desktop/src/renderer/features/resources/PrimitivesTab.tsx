import { useState } from 'react';
import type { TransitionSpec } from '@linetest/contracts';
import { command, TRANSITIONS } from '../../shared/model/workbench-view';
import { addClip, addEffect, CLIP_NAMES, EFFECT_NAMES, type ClipKind } from './clip-factory';
import type { ResourcePanelProps } from './ResourcePanel';
import s from './ResourcePanel.module.css';
import ui from '../../shared/styles/primitives.module.css';
export function PrimitivesTab({ view, clip, send, tick }: ResourcePanelProps) {
  const visual = view.work.tracks.filter((t) => t.kind === 'main' || t.kind === 'overlay');
  const [trackId, setTrackId] = useState(visual[0]?.id ?? '');
  const chosen = visual.find((t) => t.id === trackId) ?? visual[0],
    voice = view.work.tracks.find((t) => t.kind === 'voice');
  const timing = view.timeline.clips.find((c) => c.clipId === clip?.id);
  const sorted = view.timeline.clips
    .filter((c) => c.trackId === timing?.trackId)
    .sort((a, b) => a.range.startTick - b.range.startTick);
  const next = timing ? sorted[sorted.indexOf(timing) + 1] : undefined;
  const adjacent =
    timing && next && next.range.startTick <= timing.range.endTick ? next : undefined;
  function insert(kind: ClipKind) {
    const track = kind === 'narration' ? voice : chosen;
    if (!track) return;
    const end = view.timeline.clips
      .filter((c) => c.trackId === track.id)
      .reduce((v, c) => Math.max(v, c.range.endTick), 0);
    const at = track.kind === 'overlay' ? tick : end;
    void send(command(addClip(kind, track.id, at, crypto.randomUUID())));
  }
  function transition(kind: TransitionSpec['kind']) {
    if (!clip || !adjacent || !timing) return;
    void send(
      command({
        type: 'add_transition',
        transition: {
          id: crypto.randomUUID(),
          kind,
          fromClipId: clip.id,
          toClipId: adjacent.clipId,
          durationTicks:
            kind === 'cut'
              ? 0
              : Math.min(
                  30000,
                  timing.range.endTick - timing.range.startTick,
                  adjacent.range.endTick - adjacent.range.startTick,
                ),
        },
      }),
    );
  }
  return (
    <fieldset disabled={view.status === 'preview'}>
      <h3>添加片段</h3>
      <label className={ui.row}>
        画面轨道
        <select value={chosen?.id ?? ''} onChange={(e) => setTrackId(e.target.value)}>
          {visual.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
        </select>
      </label>
      <div className={s.libraryGrid}>
        {(Object.keys(CLIP_NAMES) as ClipKind[]).map((k) => (
          <button key={k} disabled={k === 'narration' ? !voice : !chosen} onClick={() => insert(k)}>
            <span>+</span>
            {CLIP_NAMES[k]}
          </button>
        ))}
      </div>
      <h3>片段特效</h3>
      <div className={s.libraryGrid}>
        {(Object.keys(EFFECT_NAMES) as (keyof typeof EFFECT_NAMES)[]).map((k) => (
          <button
            key={k}
            disabled={!clip || clip.locks.locked}
            onClick={() => clip && void send(command(addEffect(k, clip, crypto.randomUUID())))}
          >
            {EFFECT_NAMES[k]}
          </button>
        ))}
      </div>
      <h3>转至下一片段</h3>
      {clip && !adjacent && <small>需要同轨相接或重叠的下一片段</small>}
      <div className={s.libraryGrid}>
        {(Object.keys(TRANSITIONS) as TransitionSpec['kind'][]).map((k) => (
          <button key={k} disabled={!adjacent || clip?.locks.locked} onClick={() => transition(k)}>
            {TRANSITIONS[k]}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
