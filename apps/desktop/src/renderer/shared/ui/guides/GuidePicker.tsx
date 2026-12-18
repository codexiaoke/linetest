import { useId, useLayoutEffect, useState } from 'react';
import { ArrowRight01Icon, Film01Icon, PaintBoardIcon } from '@hugeicons/core-free-icons';
import type { LibraryGuide, WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../model/workbench-view';
import { Button } from '../controls/Button';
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

type Style = WorkbenchSnapshot['templates']['styleKits'][number];

/** 模板按作品生效，风格只填进本轮对话。入口共用，操作范围分别写在选择前。 */
export function WorkGuidePicker({
  snapshot,
  send,
  suggestStyle,
}: {
  snapshot: WorkbenchSnapshot;
  send: Send;
  suggestStyle: ((kit: Style) => void) | undefined;
}) {
  const { trigger, panel, open, setOpen } = usePopup();
  const [selecting, select] = useState(false);
  const id = useId();
  useLayoutEffect(() => {
    if (open) panel.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus();
  }, [open, panel]);
  const { view, creativeGuides, templates } = snapshot;
  if (view.status === 'empty') return null;
  const active = view.work.templateContext?.guide;
  const styleId = view.work.templateContext?.styleKitId;
  const kits = suggestStyle ? templates.styleKits : [];
  const label = kits.length ? '模板与风格' : '创作模板';
  function close() {
    setOpen(false);
    trigger.current?.focus();
  }
  function browse() {
    close();
    void send({ type: 'refresh_template_catalog', guidesOnly: true });
    select(true);
  }
  return (
    <>
      <Button
        ref={trigger}
        className={s.preferences}
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        data-active={!!active}
        title={active ? label + ' · ' + active.name : label}
        onClick={() => setOpen(!open)}
      >
        <Icon icon={PaintBoardIcon} size={16} />
        <span>{active?.name ?? label}</span>
      </Button>
      {open && (
        <div
          ref={panel}
          id={id}
          role="group"
          aria-label={label}
          popover="manual"
          className={popup.popup + ' ' + s.preferencesMenu}
        >
          <Button className={s.choice} onClick={browse} disabled={view.status !== 'base'}>
            <Icon icon={Film01Icon} size={18} />
            <span>
              创作模板<small>{active?.name ?? '为这个作品选择剪辑偏好'}</small>
            </span>
            <Icon icon={ArrowRight01Icon} size={14} />
          </Button>
          {!!kits.length && (
            <div className={s.styles}>
              <small>成片风格 · 填入本轮对话</small>
              {kits.map((kit) => (
                <Button
                  key={kit.id}
                  className={s.choice}
                  title={kit.tagline}
                  onClick={() => {
                    close();
                    suggestStyle?.(kit);
                  }}
                >
                  <span className={s.palette} aria-hidden="true">
                    {Object.values(kit.palettePreview).map((color, index) => (
                      <i key={index} style={{ backgroundColor: color }} />
                    ))}
                  </span>
                  <span>{kit.name}</span>
                  {kit.id === styleId && <small>当前</small>}
                </Button>
              ))}
            </div>
          )}
        </div>
      )}
      {selecting && (
        <GuideDialog
          initial="gallery"
          guides={creativeGuides}
          active={active}
          send={send}
          back={() => select(false)}
          choose={(item) => send({ type: 'set_creative_guide', id: item?.id ?? null })}
        />
      )}
    </>
  );
}
