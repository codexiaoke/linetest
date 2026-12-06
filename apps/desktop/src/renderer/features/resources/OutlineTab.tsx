import { timecode } from '../../shared/model/workbench-view';
import type { ResourcePanelProps } from './ResourcePanel';
import s from './ResourcePanel.module.css';
import ui from '../../shared/styles/primitives.module.css';
export function OutlineTab({ view, clip, select }: ResourcePanelProps) {
  return (
    <>
      {view.timeline.unresolved.length > 0 && (
        <div className={ui.warning}>
          <strong>语义锚点失联</strong>
          {view.timeline.unresolved.map((u) => (
            <p key={u.clipId}>
              {u.clipId} → {u.targetClipId} / {u.cueId}
            </p>
          ))}
        </div>
      )}
      {view.work.tracks.map((track) => (
        <section className={s.trackOutline} key={track.id}>
          <h3>
            {track.title}
            <small>{track.clips.length}</small>
          </h3>
          {track.clips.map((c) => {
            const t = view.timeline.clips.find((i) => i.clipId === c.id);
            return (
              <button
                key={c.id}
                aria-pressed={clip?.id === c.id}
                onClick={() => select(c.id, t?.startFrame ?? 0)}
              >
                <strong>
                  {c.locks.locked || c.locks.elementIds.length ? '🔒 ' : ''}
                  {c.title || c.id}
                </strong>
                {t && (
                  <small>
                    {timecode(t.range.startTick)} – {timecode(t.range.endTick)}
                    <br />帧 [{t.startFrame}, {t.endFrame})
                  </small>
                )}
              </button>
            );
          })}
        </section>
      ))}
    </>
  );
}
