import { useId, useRef, useLayoutEffect, useEffectEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Cancel01Icon } from '@hugeicons/core-free-icons';
import { Icon } from '../primitives/Icon';
import { Button } from '../controls/Button';
import { ErrorBanner } from './ErrorBanner';
import s from './Dialog.module.css';
/** 模态层挂在主题根下，背景不可操作。卸载时恢复背景与触发焦点，操作错误留在弹窗内。 */
export function Dialog({
  title,
  close,
  size = 'default',
  children,
}: {
  title: string;
  close: () => void;
  size?: 'default' | 'medium' | 'wide' | 'creation' | 'gallery';
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null),
    id = useId();
  const host = typeof document === 'undefined' ? null : document.getElementById('workbench');
  const dismiss = useEffectEvent(close);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const previous = document.activeElement;
    const background = Array.from(el.parentElement?.children ?? []).filter(
      (n): n is HTMLElement => n instanceof HTMLElement && n !== el && !n.inert,
    );
    background.forEach((n) => {
      n.inert = true;
    });
    if (!el.contains(previous)) el.querySelector('button')?.focus();
    // 关闭错误条可能同时移除焦点所在按钮，仍需在文档层接住 Esc 和 Tab。
    const onKey = (event: KeyboardEvent) => {
      if (el.inert || event.defaultPrevented) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        dismiss();
        return;
      }
      if (event.key !== 'Tab') return;
      const controls = Array.from(
        el.querySelectorAll<HTMLElement>(
          'button:enabled,input:enabled,textarea:enabled,a[href],[tabindex="0"]',
        ),
      ).filter((n) => n.tabIndex >= 0 && n.getClientRects().length);
      const edge = event.shiftKey ? controls[0] : controls.at(-1);
      if (!el.contains(document.activeElement) || edge === document.activeElement) {
        event.preventDefault();
        (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      background.forEach((n) => {
        n.inert = false;
      });
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  const content = (
    <div
      ref={ref}
      className={s.overlay}
      data-creation={size === 'creation' || size === 'gallery' ? '' : undefined}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        className={s.dialog}
        data-size={size}
      >
        <header>
          <h2 id={id}>{title}</h2>
          <Button iconOnly aria-label="关闭窗口" onClick={close}>
            <Icon icon={Cancel01Icon} />
          </Button>
        </header>
        <ErrorBanner />
        <div className={s.body}>{children}</div>
      </section>
    </div>
  );
  return host ? createPortal(content, host) : content;
}
