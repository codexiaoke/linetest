import s from './Switch.module.css';
/** 布尔参数只在宿主返回新值后改变显示状态。 */
export function Switch({
  checked,
  onChange,
  disabled,
  'aria-label': label,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  'aria-label': string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      className={s.switch}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  );
}
