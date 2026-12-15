import { createContext, useContext } from 'react';
import { Cancel01Icon } from '@hugeicons/core-free-icons';
import { Button } from '../controls/Button';
import { Icon } from '../primitives/Icon';
import s from './Dialog.module.css';
export const ErrorContext = createContext<{ message: string; dismiss: () => void } | null>(null);
/** 宿主操作失败时显示可关闭的具体错误。 */
export function ErrorBanner() {
  const feedback = useContext(ErrorContext);
  if (!feedback?.message) return null;
  return (
    <div className={s.error} role="alert">
      <strong>操作失败</strong>
      <span>{feedback.message}</span>
      <Button iconOnly aria-label="关闭错误提示" onClick={feedback.dismiss}>
        <Icon icon={Cancel01Icon} />
      </Button>
    </div>
  );
}
