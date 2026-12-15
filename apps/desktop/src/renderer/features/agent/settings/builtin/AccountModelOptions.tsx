import type { SessionConfig } from '../agent-settings-helpers';
import { Button } from '../../shared';
import s from '../AgentModelPicker.module.css';

/** 宿主按账号连续排列选项，保持原顺序与快捷键一致，回传完整 ID（模型 ID 也可能带斜杠）。 */
export function AccountModelOptions({
  options,
  selected,
  onSelect,
}: {
  options: SessionConfig['options'];
  selected: string;
  onSelect: (value: string) => void;
}) {
  return options.map((opt, index) => {
    const separator = opt.label.indexOf(' / ');
    const account = opt.id.split('/')[0];
    const previous = options[index - 1]?.id.split('/')[0];
    return (
      <div key={opt.id}>
        {separator >= 0 && account !== previous && (
          <div className={s.accountName}>{opt.label.slice(0, separator)}</div>
        )}
        <Button
          className={s.rowItem}
          aria-label={opt.label}
          title={opt.label}
          aria-pressed={selected === opt.id}
          onClick={() => onSelect(opt.id)}
        >
          <span className={s.rowLabel}>
            {separator >= 0 ? opt.label.slice(separator + 3) : opt.label}
          </span>
          {index < 9 && <kbd className={s.indexKey}>⌘{index + 1}</kbd>}
        </Button>
      </div>
    );
  });
}
