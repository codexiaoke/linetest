import { createContext } from 'react';
import type { messageTargets } from './targets';

/** 导演回复、用户气泡和工作记录共享同一套只读定位与剪贴板反馈。 */
export const MessageContext = createContext<{
  targets: ReturnType<typeof messageTargets>;
  quote: (text: string) => void;
  notify: (message: string) => void;
} | null>(null);

export async function copyText(text: string, notify?: (message: string) => void) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    notify?.('复制失败，请重新选择内容后再试。');
    return false;
  }
}
