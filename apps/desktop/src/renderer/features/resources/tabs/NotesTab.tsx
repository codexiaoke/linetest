import { useState, type FormEvent } from 'react';
import { isHostAsset } from '@linetest/contracts';
import { clockTime, command, tickFrame, timecode, type WorkView } from '../../../shared/model';
import { Button, SegmentedControl, TextField } from '../../../shared/ui';
import { ReferenceButton } from '../components/ReferenceButton';
import type { ResourcePanelProps } from '../model/types';
import { NotesAuditSection } from './NotesAuditSection';
import s from './NotesTab.module.css';

type AnnotationItem = WorkView['work']['annotations'][number];

function NoteCard({
  note,
  fps,
  editable,
  lockedNote,
  select,
  seek,
  send,
}: Pick<ResourcePanelProps, 'select' | 'seek' | 'send'> & {
  note: AnnotationItem;
  fps: WorkView['work']['fps'];
  editable: boolean;
  lockedNote: boolean;
}) {
  const resolved = note.status === 'resolved';
  return (
    <article className={s.note} data-resolved={resolved}>
      <div className={s.actions}>
        <Button
          size="xs"
          className={s.time}
          title={'跳转到批注（' + timecode(note.atTick) + '）'}
          onClick={() => {
            const frame = tickFrame(note.atTick, fps);
            if (note.clipId) select(note.clipId, frame);
            else seek(frame);
          }}
        >
          {clockTime(note.atTick)}
        </Button>
        <ReferenceButton
          target={{ kind: 'annotation', annotationId: note.id }}
          text={note.text}
          name={' 批注 ' + note.text}
        />
        <Button
          size="xs"
          aria-pressed={resolved}
          title={resolved ? '重新打开' : '标为已解决'}
          disabled={!editable || lockedNote}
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
      {lockedNote && <p>这段已定稿，批注暂时不能修改，可以新加一条。</p>}
    </article>
  );
}

/** 底部审校面板包含时间点待办批注与素材授权/片段出处核对两个子视图。 */
export function NotesTab({ view, clip, tick, select, seek, send }: ResourcePanelProps) {
  const [section, setSection] = useState<'notes' | 'audit'>('notes');
  const [saving, setSaving] = useState(false);
  const notes = [...view.work.annotations].sort((a, b) => a.atTick - b.atTick);
  const editable = view.status === 'base';
  const locked = new Set(
    view.work.tracks.flatMap((t) => t.clips.filter((c) => c.locks.locked).map((c) => c.id)),
  );
  const provenanceClips = view.work.tracks.flatMap((track) =>
    track.clips.filter((item) => item.provenance.length),
  );
  const timings = new Map(view.timeline.clips.map((t) => [t.clipId, t]));
  const openCount = notes.filter((n) => n.status === 'open').length;
  const assets = view.work.assets.filter((asset) => !isHostAsset(asset));
  const unconfirmedCount = assets.filter((asset) => asset.licenseStatus === 'unconfirmed').length;

  async function addNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const text = String(new FormData(form).get('note') ?? '').trim();
    if (!text || saving || !editable) return;
    setSaving(true);
    try {
      const ok = await send(
        command({
          type: 'add_annotation',
          annotation: {
            id: crypto.randomUUID(),
            atTick: tick,
            text,
            status: 'open',
            // 定稿后宿主拒绝关联该片段的批注，新的反馈只记在当前时间点。
            ...(clip && !clip.locks.locked && { clipId: clip.id }),
          },
        }),
      );
      if (ok) form.reset();
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className={s.tabs}>
        <SegmentedControl
          label="审校视图"
          value={section}
          onChange={setSection}
          options={[
            { value: 'notes', label: openCount ? '待办批注 (' + openCount + ')' : '待办批注' },
            {
              value: 'audit',
              label: unconfirmedCount ? '出处与授权 (' + unconfirmedCount + ')' : '出处与授权',
            },
          ]}
        />
      </div>
      {section === 'notes' ? (
        <>
          <form aria-label="添加批注" className={s.form} onSubmit={addNote}>
            <TextField
              name="note"
              required
              aria-label="批注内容"
              placeholder="记录当前位置的修改想法…"
              disabled={!editable || saving}
            />
            <div className={s.formActions}>
              <span title={timecode(tick)}>{clockTime(tick)}</span>
              <Button variant="subtle" size="xs" type="submit" disabled={!editable || saving}>
                添加批注
              </Button>
            </div>
          </form>
          {!notes.length && <p>暂无批注</p>}
          {notes.map((note) => (
            <NoteCard
              key={note.id}
              note={note}
              fps={view.work.fps}
              editable={editable}
              lockedNote={note.clipId !== undefined && locked.has(note.clipId)}
              select={select}
              seek={seek}
              send={send}
            />
          ))}
        </>
      ) : (
        <NotesAuditSection
          assets={assets}
          provenanceClips={provenanceClips}
          timings={timings}
          editable={editable}
          select={select}
          send={send}
        />
      )}
    </>
  );
}
