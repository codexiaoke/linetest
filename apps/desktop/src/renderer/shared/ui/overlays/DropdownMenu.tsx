import { useId, useLayoutEffect, useRef } from 'react';
import { MoreHorizontalIcon } from '@hugeicons/core-free-icons';
import { Icon } from '../primitives/Icon';
import { Button } from '../controls/Button';
import { Badge } from '../primitives/Badge';
import { usePopup } from '../usePopup';
import { nextOptionIndex } from '../keyboard';
import s from './DropdownMenu.module.css';
import popup from '../Popup.module.css';

interface Action {
  label: string;
  icon: typeof MoreHorizontalIcon;
  run: () => void;
  detail?: string;
  checked?: boolean;
  groupStart?: boolean;
}
/** 工具菜单以焦点指示当前操作，关闭或执行后把焦点交回触发按钮。 */
export function DropdownMenu({
  label,
  items,
  icon = MoreHorizontalIcon,
}: {
  label: string;
  items: readonly Action[];
  icon?: typeof MoreHorizontalIcon;
}) {
  const { open, setOpen, trigger, panel } = usePopup(),
    id = useId();
  const enterFromEnd = useRef(false);
  useLayoutEffect(() => {
    if (open) {
      const items = panel.current?.querySelectorAll('button');
      if (items?.length) items[enterFromEnd.current ? items.length - 1 : 0]?.focus();
      enterFromEnd.current = false;
    }
  }, [open, panel]);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  return (
    <>
      <Button
        ref={trigger}
        iconOnly
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            enterFromEnd.current = e.key === 'ArrowUp';
            setOpen(true);
          }
        }}
      >
        <Icon icon={icon} />
      </Button>
      {open && (
        <>
          <div
            className={popup.backdrop}
            data-popup-backdrop=""
            aria-hidden="true"
            onPointerDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
            }}
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
            }}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
          />
          <div
            ref={panel}
            id={id}
            role="menu"
            aria-label={label}
            className={popup.popup + ' ' + s.menu}
            popover="manual"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                close();
                return;
              }
              if (e.key === 'Tab') {
                close();
                return;
              }
              const buttons = Array.from(e.currentTarget.querySelectorAll('button'));
              const index = buttons.findIndex((b) => b === document.activeElement);
              const next = nextOptionIndex({
                key: e.key,
                index,
                count: buttons.length,
                axis: 'vertical',
                wrap: true,
              });
              if (next === undefined) return;
              e.preventDefault();
              buttons[next]?.focus();
            }}
          >
            {items.map((item) => (
              <div key={item.label}>
                {item.groupStart && <div role="separator" className={s.line} />}
                <button
                  type="button"
                  className={popup.item}
                  tabIndex={-1}
                  role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                  aria-checked={item.checked}
                  onClick={() => {
                    close();
                    item.run();
                  }}
                >
                  <Icon icon={item.icon} size={15} />
                  {item.label}
                  {item.detail && (
                    <span className={s.detail}>
                      <Badge>{item.detail}</Badge>
                    </span>
                  )}
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </>
  );
}
