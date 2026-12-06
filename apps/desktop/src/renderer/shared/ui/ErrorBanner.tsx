import { createContext, useContext } from 'react';
import s from './Dialog.module.css';
export const ErrorContext = createContext<{ message: string; dismiss: () => void } | null>(null);
/** 原生模态会使外部控件不可点击，错误条随当前操作显示在窗口内或工作台底部。 */
export function ErrorBanner() {
  const feedback = useContext(ErrorContext);
  if (!feedback?.message) return null;
  return (
    <div className={s.error} role="alert">
      <strong>操作失败</strong>
      <span>{feedback.message}</span>
      <button aria-label="关闭错误提示" onClick={feedback.dismiss}>
        ×
      </button>
    </div>
  );
}
