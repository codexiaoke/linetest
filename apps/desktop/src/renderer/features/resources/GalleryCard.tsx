import type { ReactNode } from 'react';
import s from './ComponentsTab.module.css';

/** 元素、特效与转场共用静态图卡，不接收编辑或拖放事件。 */
export function GalleryCard({
  kind,
  label,
  description,
  children,
  runtime,
}: {
  kind: string;
  label: string;
  description: string;
  children: ReactNode;
  runtime?: string;
}) {
  return (
    <article className={s.primitive} data-kind={kind}>
      <span className={s.sample}>{children}</span>
      <div className={s.label}>
        {label}
        <small>{description}</small>
        {runtime && <small>{runtime}</small>}
      </div>
    </article>
  );
}
