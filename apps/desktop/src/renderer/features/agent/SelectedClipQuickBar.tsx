import type { ProvenanceSpec } from '@linetest/contracts';
import { type ClipView, type Send, command, activeTake } from '../../shared/model/workbench-view';
import s from './AgentPanel.module.css';
import ui from '../../shared/styles/primitives.module.css';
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
    <div className={s.clipBar} aria-label="选中片段快捷条">
      <header>
        <strong>{clip.title || clip.id}</strong>
        <button
          disabled={!editable}
          onClick={() =>
            void send(
              command({ type: clip.locks.locked ? 'unlock_clip' : 'lock_clip', clipId: clip.id }),
            )
          }
        >
          {clip.locks.locked ? '解锁片段' : '锁定片段'}
        </button>
      </header>
      <label className={ui.row}>
        采用候选
        <select
          aria-label="采用候选"
          value={clip.activeTakeId}
          disabled={!editable || clip.locks.locked}
          onChange={(e) =>
            void send(command({ type: 'switch_take', clipId: clip.id, takeId: e.target.value }))
          }
        >
          {clip.takes.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
      </label>
      <details>
        <summary>
          出处 {clip.provenance.length} · 元素锁 {clip.locks.elementIds.length}
        </summary>
        {!clip.provenance.length && <small>暂无出处记录</small>}
        {clip.provenance.map((p) => (
          <p key={p.id}>{sourceText(p.source)}</p>
        ))}
        {Array.from(ids, (id) => (
          <button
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
          </button>
        ))}
      </details>
    </div>
  );
}
