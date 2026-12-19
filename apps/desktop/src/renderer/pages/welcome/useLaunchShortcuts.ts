import { useEffect } from 'react';
import type { Send } from '../../shared/model';
import { isShortcutReserved } from '../../shared/ui';

export type WelcomeDialog =
  'create' | 'course' | { guideId: string; prompt?: string | undefined } | null;

/** 弹窗接管焦点时，首页不再响应快捷键。 */
export function useLaunchShortcuts(
  send: Send,
  dialog: WelcomeDialog,
  onDialogChange: (next: WelcomeDialog) => void,
) {
  useEffect(() => {
    if (dialog) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || isShortcutReserved(e)) return;
      const key = e.key.toLowerCase();
      if (key === 'n') {
        e.preventDefault();
        onDialogChange('create');
      } else if (key === 'o') {
        e.preventDefault();
        void send({ type: 'open_work' });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dialog, onDialogChange, send]);
}
