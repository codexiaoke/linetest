import type { ReactNode } from 'react';
import { nextOptionIndex } from '../keyboard';
import s from './SegmentedControl.module.css';
interface Props<T extends string> {
  label: string;
  value: T;
  options: readonly { value: T; label: ReactNode; title?: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
  vertical?: boolean;
}
/** 互斥选项支持按方向切换；选中状态始终来自调用方。 */
export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  vertical,
}: Props<T>) {
  return (
    <div className={s.group} role="group" aria-label={label} data-vertical={vertical || undefined}>
      {options.map((o, i) => (
        <button
          type="button"
          key={o.value}
          title={o.title}
          disabled={disabled}
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => {
            const n = nextOptionIndex({
              key: e.key,
              index: i,
              count: options.length,
              axis: vertical ? 'vertical' : 'horizontal',
              wrap: true,
            });
            if (n === undefined) return;
            e.preventDefault();
            const option = options[n];
            if (option) {
              e.currentTarget.parentElement?.querySelectorAll('button')[n]?.focus();
              onChange(option.value);
            }
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
