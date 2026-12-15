import type { ComponentPropsWithRef } from 'react';
import s from './Button.module.css';

type Props = ComponentPropsWithRef<'button'> & {
  variant?: 'ghost' | 'subtle' | 'primary' | 'danger';
  size?: 'xs' | 'sm' | 'md';
  iconOnly?: boolean;
};
/** 统一操作尺寸与强调级别。表单提交须显式指定 submit。 */
export function Button({
  variant = 'ghost',
  size = 'sm',
  iconOnly = false,
  type = 'button',
  className = '',
  ...props
}: Props) {
  return (
    <button
      type={type}
      className={s.button + ' ' + className}
      data-variant={variant}
      data-size={size}
      data-icon-only={iconOnly || undefined}
      {...props}
    />
  );
}
