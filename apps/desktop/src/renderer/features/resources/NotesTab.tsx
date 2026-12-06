import { useState, type FormEvent } from 'react';
import { command, tickFrame, timecode } from '../../shared/model';
import { Button, TextField } from '../../shared/ui';
import type { ResourcePanelProps } from './ResourcePanel';
import s from './NotesTab.module.css';

/** 批注的时间点独立于片段入点，未关联片段的批注也可直接跳帧。 */
export function NotesTab({ view, clip, tick, select, seek, send }: ResourcePanelProps) {
  const [saving, setSaving] = useState(false);
  const notes = [...view.work.annotations].sort((a, b) => a.atTick - b.atTick);
  const editable = view.status === 'base';
  const locked = new Set(
    view.work.tracks.flatMap((t) => t.clips.filter((c) => c.locks.locked).map((c) => c.id)),
  );
  async function addNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const text = String(new FormData(form).get('note') ?? '').trim();
    if (!text || saving || !editable || clip?.locks.locked) return;
    setSaving(true);
    try {
      if (
        await send(
          command({
            type: 'add_annotation',
            annotation: {
              id: crypto.randomUUID(),
              atTick: tick,
              text,
              status: 'open',
              ...(clip && { clipId: clip.id }),
            },
          }),
        )
      )
        form.reset();
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <form className={s.form} onSubmit={addNote}>
        <TextField
          name="note"
          required
          aria-label="批注内容"
          placeholder="在当前帧添加批注"
          disabled={!editable || clip?.locks.locked || saving}
        />
        <div className={s.formActions}>
          <span>{timecode(tick)}</span>
          <Button
            variant="subtle"
            size="xs"
            type="submit"
            disabled={!editable || clip?.locks.locked || saving}
          >
            添加批注
          </Button>
        </div>
      </form>
      {!notes.length && <p>暂无批注</p>}
      {notes.map((note) => {
        const resolved = note.status === 'resolved';
        return (
          <article key={note.id} className={s.note} data-resolved={resolved}>
            <div className={s.actions}>
              <Button
                size="xs"
                className={s.time}
                title="跳转到批注"
                onClick={() => {
                  const frame = tickFrame(note.atTick, view.work.fps);
                  if (note.clipId) select(note.clipId, frame);
                  else seek(frame);
                }}
              >
                {timecode(note.atTick)}
              </Button>
              <Button
                size="xs"
                aria-pressed={resolved}
                title={resolved ? '重新打开' : '标为已解决'}
                disabled={!editable || (note.clipId !== undefined && locked.has(note.clipId))}
                onClick={() =>
                  void send(
                    command({
                      type: 'update_annotation',
                      annotation: { ...note, status: resolved ? 'open' : 'resolved' },
                    }),
                  )
                }
              >
                {resolved ? '已解决' : '待办'}
              </Button>
            </div>
            <p>{note.text}</p>
          </article>
        );
      })}
    </>
  );
}
