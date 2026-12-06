import { LockIcon } from '@hugeicons/core-free-icons';
import { Button, Icon } from '../../shared/ui';
import { timecode } from '../../shared/model';
import type { ResourcePanelProps } from './ResourcePanel';
import s from './ResourcePanel.module.css';
import { primitives as ui } from '../../shared/styles';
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
              <Button
                key={c.id}
                title={t ? '帧 [' + t.startFrame + ', ' + t.endFrame + ')' : undefined}
                aria-pressed={clip?.id === c.id}
                onClick={() => select(c.id, t?.startFrame ?? 0)}
              >
                <strong>
                  {(c.locks.locked || c.locks.elementIds.length > 0) && (
                    <Icon icon={LockIcon} size={11} />
                  )}
                  {c.title || c.id}
                </strong>
                {t && (
                  <small>
                    {timecode(t.range.startTick)} – {timecode(t.range.endTick)}
                  </small>
                )}
              </Button>
            );
          })}
        </section>
      ))}
    </>
  );
}
