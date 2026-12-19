import { useId, useLayoutEffect, useState } from 'react';
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  Film01Icon,
  Layers01Icon,
} from '@hugeicons/core-free-icons';
import { sameCreativeGuide, type LibraryGuide } from '@linetest/contracts';
import type { Send, WorkView } from '../../model/workbench-view';
import { Button } from '../controls/Button';
import { Disclosure } from '../overlays/Disclosure';
import { Icon } from '../primitives/Icon';
import { usePopup } from '../usePopup';
import popup from '../Popup.module.css';
import { GuideDialog, type Panel } from './GuidePanel';
import s from './GuidePicker.module.css';

/** 新建时把选择器放在当前弹窗内，返回时表单中的草稿仍然保留。 */
export function GuidePicker({
  active,
  show,
  send,
}: {
  active?: LibraryGuide | undefined;
  show: (next: Panel) => void;
  send: Send;
}) {
  return (
    <Button
      className={s.trigger}
      onClick={() => {
        void send({ type: 'refresh_template_catalog', guidesOnly: true });
        show('gallery');
      }}
      aria-label={'创作模板，' + (active?.name ?? '不使用')}
      title={active?.name ?? '选择创作模板'}
    >
      <Icon icon={Film01Icon} size={15} />
      <span>{active?.name ?? '创作模板'}</span>
      <Icon icon={ArrowRight01Icon} size={13} />
    </Button>
  );
}

function WorkGuideButton({
  active,
  editable,
  menu,
  id,
  browse,
}: {
  active: LibraryGuide | undefined;
  editable: boolean;
  menu: ReturnType<typeof usePopup>;
  id: string;
  browse: () => void;
}) {
  const { trigger, open, setOpen } = menu;
  const disabled = !editable && !active;
  const label = active ? '创作模板，' + active.name : '选择创作模板';
  const shortName = active?.name.split(/\s+·\s+|\s*[｜|]\s*/u)[0] || active?.name;
  return (
    <Button
      ref={trigger}
      size="xs"
      className={s.workGuide}
      aria-label={label}
      aria-expanded={active ? open : undefined}
      aria-controls={open ? id : undefined}
      aria-haspopup={active ? undefined : 'dialog'}
      disabled={disabled}
      title={disabled ? '退出试看后可选择模板' : label}
      onClick={active ? () => setOpen(!open) : browse}
    >
      <Icon icon={Layers01Icon} size={14} />
      <span>{shortName ?? '模板'}</span>
      {active && <Icon icon={ArrowDown01Icon} size={11} />}
    </Button>
  );
}

/** 模板跟随当前作品或课节。即使本机模板已被修改，也只展示作品选用时保存的指导。 */
export function WorkGuidePicker({
  view,
  guides,
  send,
}: {
  view: WorkView;
  guides: readonly LibraryGuide[];
  send: Send;
}) {
  const menu = usePopup();
  const { trigger, panel, open, setOpen } = menu;
  const [selecting, select] = useState(false);
  const id = useId();
  useLayoutEffect(() => {
    if (open) panel.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus();
  }, [open, panel]);
  const active = view.work.templateContext?.guide;
  const editable = view.status === 'base';
  const cover = open && active && guides.find((guide) => sameCreativeGuide(guide, active))?.cover;

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }
  function browse() {
    close();
    void send({ type: 'refresh_template_catalog', guidesOnly: true });
    select(true);
  }
  function choose(item?: LibraryGuide) {
    return send({ type: 'set_creative_guide', id: item?.id ?? null });
  }
  return (
    <>
      <WorkGuideButton active={active} editable={editable} menu={menu} id={id} browse={browse} />
      {open && active && (
        <div
          ref={panel}
          id={id}
          role="group"
          aria-label="当前创作模板"
          popover="manual"
          className={popup.popup + ' ' + s.guideMenu}
        >
          <div className={s.guideHeading}>
            {cover && <img src={cover} alt="" />}
            <strong>{active.name}</strong>
          </div>
          <Disclosure title="查看创作指导">
            <p>{active.body}</p>
          </Disclosure>
          <small>
            {editable ? '更改从下一轮对话起生效，不影响已有画面。' : '退出试看后可更换或移除模板。'}
          </small>
          <div className={s.actions}>
            <Button variant="subtle" onClick={browse} disabled={!editable}>
              更换模板
            </Button>
            <Button
              disabled={!editable}
              onClick={() => {
                close();
                void choose();
              }}
            >
              移除模板
            </Button>
          </div>
        </div>
      )}
      {selecting && editable && (
        <GuideDialog
          initial="gallery"
          guides={guides}
          active={active}
          send={send}
          back={() => select(false)}
          choose={choose}
        />
      )}
    </>
  );
}
