import { useId, useState, type ReactNode } from 'react';
import { ArrowRight01Icon } from '@hugeicons/core-free-icons';
import { Icon } from '../primitives/Icon';
import s from './Disclosure.module.css';
/** 折叠时保留内容状态并移出焦点顺序。 */
export function Disclosure({
  title,
  children,
  defaultOpen = false,
}: {
  title: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const id = useId(),
    [open, setOpen] = useState(defaultOpen);
  return (
    <div className={s.disclosure}>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <Icon icon={ArrowRight01Icon} size={12} />
        {title}
      </button>
      <div id={id} hidden={!open}>
        {children}
      </div>
    </div>
  );
}
