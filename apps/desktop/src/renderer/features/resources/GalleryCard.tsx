import { useContext, type ReactNode } from 'react';
import { DirectorComposerContext } from '../../shared/model';
import { Button } from '../../shared/ui';
import s from './ComponentsTab.module.css';

/** 把图库条目写入导演草稿，保留用户决定何时发送。 */
export function SuggestButton({ text, label = '选用' }: { text: string; label?: string }) {
  const composer = useContext(DirectorComposerContext);
  return (
    <Button
      size="xs"
      variant="subtle"
      title={text}
      disabled={!composer}
      onClick={() => composer?.suggest(text)}
    >
      {label}
    </Button>
  );
}

/** 极简视觉图卡：大预览图 + 单行名称，整卡点击即可填入导演草稿，悬停浮现选用标记与完整说明。 */
export function GalleryCard({
  kind,
  label,
  description,
  children,
  suffix = '',
}: {
  kind: string;
  label: string;
  description: string;
  children: ReactNode;
  suffix?: '' | '特效' | '转场';
}) {
  const composer = useContext(DirectorComposerContext);
  const promptText = '用「' + label + '」' + suffix;
  return (
    <article className={s.primitive} data-kind={kind}>
      <button
        type="button"
        className={s.cardAction}
        title={label + '：' + description + '（点击交给导演）'}
        aria-label={'选用' + label}
        aria-description={description}
        disabled={!composer}
        onClick={() => composer?.suggest(promptText)}
      >
        <span className={s.sample}>
          {children}
          <span className={s.usePill} aria-hidden="true">
            + 选用
          </span>
        </span>
        <span className={s.label}>{label}</span>
      </button>
    </article>
  );
}
