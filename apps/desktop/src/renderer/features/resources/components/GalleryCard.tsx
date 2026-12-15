import { useContext, type ReactNode } from 'react';
import {
  clearActiveTimelineDrag,
  DirectorComposerContext,
  writeTimelineDrag,
  type TimelineDragPayload,
} from '../../../shared/model';
import { Button } from '../../../shared/ui';
import s from './GalleryCard.module.css';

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

/** 极简视觉图卡：点击填入导演草稿，也支持直接拖入时间轴落轨/挂靠片段。 */
export function GalleryCard({
  kind,
  label,
  description,
  children,
  dragPayload,
  suffix = '',
}: {
  kind: string;
  label: string;
  description: string;
  children: ReactNode;
  dragPayload?: TimelineDragPayload | undefined;
  suffix?: '' | '特效' | '转场';
}) {
  const composer = useContext(DirectorComposerContext);
  const promptText = '用「' + label + '」' + suffix;
  return (
    <article
      className={s.primitive}
      data-kind={kind}
      draggable={Boolean(dragPayload)}
      onDragStart={(e) => {
        if (!dragPayload) return;
        writeTimelineDrag(e.dataTransfer, dragPayload);
      }}
      onDragEnd={() => clearActiveTimelineDrag()}
    >
      <button
        type="button"
        className={s.cardAction}
        title={
          label +
          '：' +
          description +
          (dragPayload ? '（点击交给导演，或直接拖到时间轴）' : '（点击交给导演）')
        }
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
