/** 输入、弹窗和弹出菜单保留自身的键盘操作，避免触发剪辑台快捷键。 */
export function isShortcutReserved(event: KeyboardEvent) {
  return (
    event.defaultPrevented ||
    event.isComposing ||
    Boolean(document.querySelector('[aria-modal="true"], [popover]:popover-open')) ||
    (event.target instanceof HTMLElement &&
      (event.target.isContentEditable ||
        Boolean(event.target.closest('input,textarea,[role="combobox"],[role="slider"]'))))
  );
}

export interface NextOptionInput {
  key: string;
  index: number;
  count: number;
  axis: 'horizontal' | 'vertical';
  wrap: boolean;
}

/** 按可用选项计算键盘焦点；菜单和分段可循环，选择器停在两端。无关按键交还调用方。 */
export function nextOptionIndex(input: NextOptionInput) {
  const { key, index, count, axis, wrap } = input;
  if (!count) return;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  const backward = axis === 'vertical' ? 'ArrowUp' : 'ArrowLeft';
  const forward = axis === 'vertical' ? 'ArrowDown' : 'ArrowRight';
  if (key !== backward && key !== forward) return;
  const next = index + (key === backward ? -1 : 1);
  return wrap ? (next + count) % count : Math.min(count - 1, Math.max(0, next));
}
