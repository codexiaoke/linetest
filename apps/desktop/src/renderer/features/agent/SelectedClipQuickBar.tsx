import { Button, Disclosure, FieldLabel, Select } from '../../shared/ui';
import type { ProvenanceSpec } from '@linetest/contracts';
import { type ClipView, type Send, command, activeTake } from '../../shared/model';
import s from './AgentPanel.module.css';
import { primitives as ui } from '../../shared/styles';
function sourceText(src: ProvenanceSpec['source']) {
  switch (src.kind) {
    case 'code':
      return src.file + ' · L' + src.startLine + '–' + src.endLine;
    case 'data':
      return [src.file, src.sheet, src.range].filter(Boolean).join(' · ');
    case 'asset':
      return [src.assetId, src.origin].filter(Boolean).join(' · ');
    case 'screenshot':
      return src.origin;
  }
}
export function SelectedClipQuickBar({
  clip,
  send,
  editable,
}: {
  clip: ClipView;
  send: Send;
  editable: boolean;
}) {
  const payload = activeTake(clip)?.payload,
    ids = new Set([
      ...clip.locks.elementIds,
      ...(payload?.kind === 'primitive_scene' ? payload.objects.map((o) => o.id) : []),
    ]);
  return (
    <div className={s.clipBar} role="group" aria-label="选中片段快捷条">
      <header>
        <strong>{clip.title || clip.id}</strong>
        <Button
          disabled={!editable}
          onClick={() =>
            void send(
              command({ type: clip.locks.locked ? 'unlock_clip' : 'lock_clip', clipId: clip.id }),
            )
          }
        >
          {clip.locks.locked ? '解锁片段' : '锁定片段'}
        </Button>
      </header>
      <FieldLabel className={ui.row}>
        采用候选
        <Select
          aria-label="采用候选"
          value={clip.activeTakeId}
          disabled={!editable || clip.locks.locked}
          options={clip.takes.map((t) => ({ value: t.id, label: t.label }))}
          onChange={(takeId) =>
            void send(command({ type: 'switch_take', clipId: clip.id, takeId }))
          }
        />
      </FieldLabel>
      <Disclosure
        title={'出处 ' + clip.provenance.length + ' · 元素锁 ' + clip.locks.elementIds.length}
      >
        {!clip.provenance.length && <small>暂无出处记录</small>}
        {clip.provenance.map((p) => (
          <p key={p.id}>{sourceText(p.source)}</p>
        ))}
        {Array.from(ids, (id) => (
          <Button
            key={id}
            disabled={!editable}
            onClick={() =>
              void send(
                command({
                  type: clip.locks.elementIds.includes(id) ? 'unlock_clip' : 'lock_clip',
                  clipId: clip.id,
                  elementId: id,
                }),
              )
            }
          >
            {clip.locks.elementIds.includes(id) ? '解锁' : '锁定'}元素 · {id}
          </Button>
        ))}
      </Disclosure>
    </div>
  );
}
