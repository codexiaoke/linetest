import { useEffect, useRef } from 'react';
import { Button } from '../../shared/ui';
import s from './TimelinePanel.module.css';

export interface ContextMenuAction {
  label: string;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
  run: () => void;
}

/** 时间轴片段与转场右键自研菜单，遵循双主题语义变量并自动限制在视口内。 */
export function TimelineContextMenu({
  x,
  y,
  actions,
  close,
}: {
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

  const maxLeft = typeof window !== 'undefined' ? Math.max(8, window.innerWidth - 208) : x;
  const maxTop = typeof window !== 'undefined' ? Math.max(8, window.innerHeight - 280) : y;
  const left = Math.min(x, maxLeft);
  const top = Math.min(y, maxTop);

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="片段快捷操作"
      className={s.contextMenu}
      style={{ left, top }}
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
}
