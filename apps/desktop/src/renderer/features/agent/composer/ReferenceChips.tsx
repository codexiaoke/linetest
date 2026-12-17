import {
  AudioWave01Icon,
  Cancel01Icon,
  Clock01Icon,
  File01Icon,
  Film02Icon,
  Image01Icon,
  LayoutGridIcon,
  Message01Icon,
  Note01Icon,
  TimelineIcon,
} from '@hugeicons/core-free-icons';
import { promptReferenceKey, type PromptReference } from '@linetest/contracts';
import { Button, Icon } from '../../../shared/ui';
import s from './ReferenceChips.module.css';

function referenceIcon(ref: PromptReference) {
  if (ref.kind === 'asset') {
    const label = ref.label ?? '';
    if (/\.(png|jpe?g|webp|gif|svg|avif)$/i.test(label)) return Image01Icon;
    if (/\.(mp4|mov|webm|mkv|avi)$/i.test(label)) return Film02Icon;
    if (/\.(wav|mp3|m4a|aac|ogg|flac)$/i.test(label)) return AudioWave01Icon;
    return File01Icon;
  }
  switch (ref.kind) {
    case 'shot':
      return Film02Icon;
    case 'transcript':
      return Message01Icon;
    case 'clip':
      return TimelineIcon;
    case 'range':
      return Clock01Icon;
    case 'annotation':
      return Note01Icon;
    case 'template':
      return LayoutGridIcon;
  }
}

/** 气泡和输入框只展示人话标签，历史消息不提供移除操作。 */
export function ReferenceChips({
  references,
  selectedKeys,
  remove,
  inline = false,
}: {
  references: readonly PromptReference[] | undefined;
  selectedKeys?: ReadonlySet<string>;
  remove?: (key: string) => void;
  inline?: boolean;
}) {
  if (!references?.length) return null;
  return (
    <div
      className={s.referenceStrip}
      data-inline={inline || undefined}
      aria-label={remove ? '待发送引用' : '用户引用'}
    >
      {references.map((ref) => {
        const key = promptReferenceKey(ref);
        const selected = selectedKeys?.has(key);
        return (
          <span
            key={key}
            className={s.contextChip}
            title={ref.label}
            data-selected={selected || undefined}
          >
            <Icon icon={referenceIcon(ref)} size={13} />
            {selected && <span className={s.selected}>已选中</span>}
            <span className={s.contextLabel}>{ref.label}</span>
            {remove && (
              <Button
                iconOnly
                className={s.contextClose}
                aria-label={'移除引用 ' + ref.label}
                onClick={() => remove(key)}
              >
                <Icon icon={Cancel01Icon} size={11} />
              </Button>
            )}
          </span>
        );
      })}
    </div>
  );
}
