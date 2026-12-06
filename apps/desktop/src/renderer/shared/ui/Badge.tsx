import type { ReactNode } from 'react';
import s from './Badge.module.css';
/** 标示数量或状态，始终保留文字信息。 */
export function Badge({
  tone = 'default',
  children,
}: {
  tone?: 'default' | 'accent' | 'warning' | 'danger' | 'success';
  children: ReactNode;
}) {
  return (
    <span className={s.badge} data-tone={tone}>
      {children}
    </span>
  );
}
