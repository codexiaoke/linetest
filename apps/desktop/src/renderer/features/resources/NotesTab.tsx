import { useState, type FormEvent } from 'react';
import { isHostAsset, type LicenseStatus } from '@linetest/contracts';
import { clockTime, command, sourceText, tickFrame, timecode } from '../../shared/model';
import { Badge, Button, FieldLabel, SegmentedControl, Select, TextField } from '../../shared/ui';
import { primitives as ui } from '../../shared/styles';
import type { ResourcePanelProps } from './ResourcePanel';
import { ReferenceButton } from './ReferenceButton';
import s from './NotesTab.module.css';

const LICENSES = {
  unconfirmed: '待确认',
  owned: '自有',
  licensed: '已授权',
  restricted: '受限',
} as const;
const MEDIA_TYPES = {
  video: '视频',
  image: '图片',
  audio: '音频',
  font: '字体',
  image_sequence: '图像序列',
  model_3d: '3D 模型',
} as const;
const LICENSE_OPTIONS = Object.entries(LICENSES).map(([value, label]) => ({ value, label }));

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
      if (
        await send(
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
        )
      )
        form.reset();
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
          {notes.map((note) => {
            const resolved = note.status === 'resolved';
            const lockedNote = note.clipId !== undefined && locked.has(note.clipId);
            return (
              <article key={note.id} className={s.note} data-resolved={resolved}>
                <div className={s.actions}>
                  <Button
                    size="xs"
                    className={s.time}
                    title={'跳转到批注（' + timecode(note.atTick) + '）'}
                    onClick={() => {
                      const frame = tickFrame(note.atTick, view.work.fps);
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
          })}
        </>
      ) : (
        <>
          {!assets.length && !provenanceClips.length && <p>暂无登记素材授权或片段出处</p>}
          {assets.length > 0 && <h3>素材授权</h3>}
          {assets.map((asset) => {
            const name = asset.location.path.split(/[\\/]/).at(-1) || asset.id;
            return (
              <article className={ui.card} key={asset.id}>
                <div className={s.identity}>
                  <Badge>{MEDIA_TYPES[asset.kind]}</Badge>
                  <strong title={name}>{name}</strong>
                </div>
                <FieldLabel>
                  授权状态
                  <Select
                    aria-label="授权状态"
                    value={asset.licenseStatus}
                    options={LICENSE_OPTIONS}
                    disabled={!editable}
                    onChange={(value) =>
                      void send(
                        command({
                          type: 'update_asset',
                          asset: { ...asset, licenseStatus: value as LicenseStatus },
                        }),
                      )
                    }
                  />
                </FieldLabel>
              </article>
            );
          })}
          {provenanceClips.length > 0 && <h3>片段出处</h3>}
          {provenanceClips.map((item) => {
            const timing = timings.get(item.id);
            return (
              <article className={ui.card} key={item.id}>
                <div className={s.actions}>
                  <strong>{item.title || item.id}</strong>
                  {timing && (
                    <Button
                      size="xs"
                      className={s.time}
                      title={timecode(timing.range.startTick)}
                      onClick={() => select(item.id, timing.startFrame)}
                    >
                      {clockTime(timing.range.startTick)}
                    </Button>
                  )}
                </div>
                {item.provenance.map((p) => (
                  <p key={p.id}>{sourceText(p.source)}</p>
                ))}
              </article>
            );
          })}
        </>
      )}
    </>
  );
}
