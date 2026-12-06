import { useRef, useId, useEffect, type ReactNode } from 'react';
import { ErrorBanner } from './ErrorBanner';
import s from './Dialog.module.css';
/** 原生模态窗口负责焦点约束、Esc 和关闭后的焦点恢复。 */
export function Dialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog ref={ref} className={s.dialog} aria-labelledby={id} onCancel={close}>
      <header>
        <h2 id={id}>{title}</h2>
        <button aria-label="关闭窗口" onClick={close}>
          ×
        </button>
      </header>
      <ErrorBanner />
      {children}
    </dialog>
  );
}
