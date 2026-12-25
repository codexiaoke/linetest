import { useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../controls/Button';
import s from './ContextMenu.module.css';

export interface ContextMenuAction {
  label: string;
  shortcut?: string | undefined;
  danger?: boolean | undefined;
  disabled?: boolean | undefined;
  separatorBefore?: boolean | undefined;
  run: () => void;
}

/** 时间轴和对话共用右键菜单，遵循双主题语义变量并自动限制在视口内。 */
export function ContextMenu({
  label,
  x,
  y,
  actions,
  close,
}: {
  label: string;
  x: number;
  y: number;
  actions: readonly ContextMenuAction[];
  close: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', close);
    };
  }, [close]);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    el.style.left = Math.max(8, Math.min(x, window.innerWidth - el.offsetWidth - 8)) + 'px';
    el.style.top = Math.max(8, Math.min(y, window.innerHeight - el.offsetHeight - 8)) + 'px';
    el.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true });
  }, [x, y]);

  // 工作过程带位移动画和裁剪，菜单挂到主题根下才能始终用视口坐标定位。
  const host = typeof document === 'undefined' ? null : document.getElementById('workbench');
  const content = (
    <div
      ref={menuRef}
      role="menu"
      aria-label={label}
      className={s.contextMenu}
      onKeyDown={(event) => {
        if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        const buttons = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'),
        );
        const offset = event.key === 'ArrowUp' ? -1 : 1;
        const index = buttons.findIndex((button) => button === event.target);
        buttons[(index + offset + buttons.length) % buttons.length]?.focus();
      }}
    >
      {actions.map((action) => (
        <div key={action.label}>
          {action.separatorBefore && <div className={s.contextDivider} role="separator" />}
          <Button
            role="menuitem"
            variant={action.danger ? 'danger' : 'ghost'}
            className={s.contextItem}
            disabled={action.disabled}
            onClick={() => {
              close();
              action.run();
            }}
          >
            <span>{action.label}</span>
            {action.shortcut && <kbd>{action.shortcut}</kbd>}
          </Button>
        </div>
      ))}
    </div>
  );
  return host ? createPortal(content, host) : content;
}
