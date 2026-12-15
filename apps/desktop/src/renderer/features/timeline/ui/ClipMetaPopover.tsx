import { ArrowDown01Icon, LockIcon, SquareUnlock02Icon } from '@hugeicons/core-free-icons';
import { activeTake, command, sourceText, type ClipView, type Send } from '../../../shared/model';
import { Button, Icon } from '../../../shared/ui';
import popup from '../../../shared/ui/Popup.module.css';
import { usePopup } from '../../../shared/ui/usePopup';
import s from './TimelineToolbar.module.css';

/** 片段来源出处与元素级定稿锁弹层。 */
export function ClipMetaPopover({
  clip,
  send,
  editable,
}: {
  clip: ClipView;
  send: Send;
  editable: boolean;
}) {
  const { open, setOpen, trigger, panel } = usePopup();
  const payload = activeTake(clip)?.payload;
  const elementIds = new Set([
    ...clip.locks.elementIds,
    ...(payload?.kind === 'primitive_scene' ? payload.objects.map((o) => o.id) : []),
  ]);
  if (!clip.provenance.length && !elementIds.size) return null;

  return (
    <>
      <Button
        ref={trigger}
        size="xs"
        variant="subtle"
        aria-expanded={open}
        aria-label="片段详情与元素锁"
        title="查看来源信息并管理元素级定稿锁"
        onClick={() => setOpen(!open)}
      >
        {clip.locks.elementIds.length > 0
          ? `已定稿 ${clip.locks.elementIds.length} 项`
          : '片段详情'}
        <Icon icon={ArrowDown01Icon} size={11} />
      </Button>
      {open && (
        <div
          ref={panel}
          className={popup.popup + ' ' + s.clipMetaPopup}
          popover="manual"
          role="group"
          aria-label="片段出处与元素锁详情"
        >
          <div className={s.clipMetaSection}>
            <strong>出处绑定</strong>
            {!clip.provenance.length && <small>暂无出处记录</small>}
            {clip.provenance.map((item) => (
              <p key={item.id}>{sourceText(item.source)}</p>
            ))}
          </div>
          {elementIds.size > 0 && (
            <div className={s.clipMetaSection}>
              <strong>元素定稿锁</strong>
              <div className={s.elementLockList}>
                {Array.from(elementIds, (id) => {
                  const locked = clip.locks.elementIds.includes(id);
                  return (
                    <Button
                      key={id}
                      size="xs"
                      variant="subtle"
                      disabled={!editable}
                      onClick={() =>
                        void send(
                          command({
                            type: locked ? 'unlock_clip' : 'lock_clip',
                            clipId: clip.id,
                            elementId: id,
                          }),
                        )
                      }
                    >
                      <Icon icon={locked ? SquareUnlock02Icon : LockIcon} size={11} />
                      {id} · {locked ? '取消定稿' : '这个元素满意，定稿'}
                    </Button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
