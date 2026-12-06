/** 输入控件、模态框以及已消费的按键保留原有键盘操作。 */
export function isShortcutReserved(event: KeyboardEvent) {
  return (
    event.defaultPrevented ||
    event.isComposing ||
    Boolean(document.querySelector('dialog[open]')) ||
    (event.target instanceof HTMLElement &&
      (event.target.isContentEditable || Boolean(event.target.closest('input,textarea,select'))))
  );
}
