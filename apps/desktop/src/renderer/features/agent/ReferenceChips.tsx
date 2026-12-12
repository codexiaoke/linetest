import {
  Cancel01Icon,
  Clock01Icon,
  Film02Icon,
  Message01Icon,
  Note01Icon,
  TimelineIcon,
  Folder01Icon,
} from '@hugeicons/core-free-icons';
import { promptReferenceKey, type PromptReference } from '@linetest/contracts';
import { Button, Icon } from '../../shared/ui';
import s from './AgentPanel.module.css';

const icons = {
  asset: Folder01Icon,
  shot: Film02Icon,
  transcript: Message01Icon,
  clip: TimelineIcon,
  range: Clock01Icon,
  annotation: Note01Icon,
};

/** 气泡和输入框只展示人话标签，历史消息不提供移除操作。 */
export function ReferenceChips({
  references,
  selectedKeys,
  remove,
}: {
  references: readonly PromptReference[] | undefined;
  selectedKeys?: ReadonlySet<string>;
  remove?: (key: string) => void;
}) {
  if (!references?.length) return null;
  return (
    <div className={s.referenceStrip} aria-label={remove ? '待发送引用' : '用户引用'}>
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
            <Icon icon={icons[ref.kind]} size={13} />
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
