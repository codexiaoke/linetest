import { useContext, type ReactNode } from 'react';
import { DirectorComposerContext } from '../../shared/model';
import { Button } from '../../shared/ui';
import s from './ComponentsTab.module.css';

/** 把图库条目写入导演草稿，保留用户决定何时发送。 */
export function SuggestButton({ text }: { text: string }) {
  const composer = useContext(DirectorComposerContext);
  return (
    <Button
      size="xs"
      variant="subtle"
      title={text}
      disabled={!composer}
      onClick={() => composer?.suggest(text)}
    >
      让导演用
    </Button>
  );
}

/** 元素、特效与转场共用静态图卡，不接收编辑或拖放事件。 */
export function GalleryCard({
  kind,
  label,
  description,
  children,
  runtime,
  suffix = '',
}: {
  kind: string;
  label: string;
  description: string;
  children: ReactNode;
  runtime?: string;
  suffix?: '' | '特效' | '转场';
}) {
  return (
    <article className={s.primitive} data-kind={kind}>
      <span className={s.sample}>{children}</span>
      <div className={s.label} title={description}>
        {label}
        <small>{description}</small>
        {runtime && <small>{runtime}</small>}
      </div>
      <SuggestButton text={'用「' + label + '」' + suffix} />
    </article>
  );
}
