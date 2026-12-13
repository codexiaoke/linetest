import type { ComponentProps } from 'react';
import s from './Field.module.css';

type TextProps = Omit<ComponentProps<'input'>, 'type'> & {
  type?: 'text' | 'search' | 'password' | 'url';
};
/** 保留文本编辑、输入法及表单校验语义，外观由工作台主题接管。 */
export function TextField({ className = '', ...props }: TextProps) {
  // 路径、程序命令与网址不是自然语言，保留其他文本字段的系统拼写偏好。
  const path = [
    'directory',
    'output',
    'path',
    'libraryDir',
    'command',
    'mcpCommand',
    'args',
  ].includes(props.name ?? '');
  return (
    <input
      spellCheck={path || props.type === 'url' ? false : undefined}
      className={s.field + ' ' + className}
      {...props}
    />
  );
}
/** 多行文本与单行字段共享聚焦状态。 */
export function TextArea({ className = '', ...props }: ComponentProps<'textarea'>) {
  return (
    <textarea
      spellCheck={props.name === 'args' ? false : undefined}
      className={s.field + ' ' + s.area + ' ' + className}
      {...props}
    />
  );
}
/** 文本标签通过包裹控件或 htmlFor 建立关联。 */
export function FieldLabel({ className = '', ...props }: ComponentProps<'label'>) {
  return <label className={s.label + ' ' + className} {...props} />;
}
