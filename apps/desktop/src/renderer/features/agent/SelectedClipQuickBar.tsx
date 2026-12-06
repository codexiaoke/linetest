import { Button, Disclosure, FieldLabel, Icon, Select } from '../../shared/ui';
import { LockIcon, SquareUnlock02Icon } from '@hugeicons/core-free-icons';
import { type ClipView, type Send, command, activeTake, sourceText } from '../../shared/model';
import s from './AgentPanel.module.css';

/** T3 Code 风格的输入卡顶部上下文条：紧凑呈现当前选中片段的锁定、候选与出处。 */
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
    <div className={s.clipContext} role="group" aria-label="选中片段快捷条">
      <div className={s.clipContextTop}>
        <span className={s.clipDot} aria-hidden="true" />
        <strong className={s.clipTitle} title={clip.title || clip.id}>
          {clip.title || clip.id}
        </strong>
        <div className={s.clipQuickControls}>
          <FieldLabel className={s.takeField}>
            <span className={s.srOnly}>采用候选</span>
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
          <Button
            size="xs"
            variant="subtle"
            disabled={!editable}
            onClick={() =>
              void send(
                command({ type: clip.locks.locked ? 'unlock_clip' : 'lock_clip', clipId: clip.id }),
              )
            }
          >
            <Icon icon={clip.locks.locked ? SquareUnlock02Icon : LockIcon} size={11} />
            {clip.locks.locked ? '解锁片段' : '锁定片段'}
          </Button>
        </div>
      </div>
      <div className={s.clipDisclosure}>
        <Disclosure
          title={'出处 ' + clip.provenance.length + ' · 元素锁 ' + clip.locks.elementIds.length}
        >
          {!clip.provenance.length && <small>暂无出处记录</small>}
          {clip.provenance.map((p) => (
            <p key={p.id}>{sourceText(p.source)}</p>
          ))}
          {ids.size > 0 && (
            <div className={s.elementLocks}>
              {Array.from(ids, (id) => (
                <Button
                  key={id}
                  size="xs"
                  variant="subtle"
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
            </div>
          )}
        </Disclosure>
      </div>
    </div>
  );
}
