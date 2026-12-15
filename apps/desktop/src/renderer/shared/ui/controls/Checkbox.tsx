import { useState } from 'react';
import { Tick02Icon } from '@hugeicons/core-free-icons';
import { Icon } from '../primitives/Icon';
import s from './Checkbox.module.css';
/** 多选表单只提交勾选项；同名选项可由 FormData.getAll 读取。 */
export function Checkbox({
  name,
  value,
  label,
  defaultChecked = false,
  onChange,
  disabled,
}: {
  name: string;
  value: string;
  label: string;
  defaultChecked?: boolean;
  onChange?: (checked: boolean) => void;
  disabled?: boolean;
}) {
  const [checked, setChecked] = useState(defaultChecked);
  return (
    <>
      <button
        type="button"
        role="checkbox"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => {
          setChecked(!checked);
          onChange?.(!checked);
        }}
        className={s.checkbox}
      >
        <span>{checked && <Icon icon={Tick02Icon} size={11} />}</span>
        {label}
      </button>
      {checked && <input type="hidden" name={name} value={value} disabled={disabled} />}
    </>
  );
}
