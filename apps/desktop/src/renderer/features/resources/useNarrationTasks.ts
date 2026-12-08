import { useLayoutEffect, useRef, useState } from 'react';
import type { DesktopRequest } from '@linetest/contracts';
import type { Send } from '../../shared/model';

/** 同一批配音沿用开始时选定的配置与排时选项。 */
export type NarrationOptions = Pick<
  Extract<DesktopRequest, { type: 'generate_tts' }>,
  'profileId' | 'speed' | 'retimeStrategy' | 'keepPreviousTake'
>;

/** 一次只提交一句，宿主推送后继续。离开作品或开启修改卡试看会取消尚未提交的句子。 */
export function useNarrationTasks(send: Send, editable: boolean) {
  const current = useRef<symbol | undefined>(undefined);
  const [progress, setProgress] = useState<{ id: string; index: number; total: number }>();
  useLayoutEffect(() => {
    setProgress(undefined);
    return () => {
      current.current = undefined;
    };
  }, [editable]);
  async function generate(ids: string[], options?: NarrationOptions) {
    if (!editable || current.current || !ids.length) return;
    const job = Symbol();
    current.current = job;
    try {
      for (const [i, id] of ids.entries()) {
        if (current.current !== job) break;
        setProgress({ id, index: i + 1, total: ids.length });
        if (!(await send({ type: 'generate_tts', clipId: id, ...options }))) break;
      }
    } finally {
      if (current.current === job) {
        current.current = undefined;
        setProgress(undefined);
      }
    }
  }
  return { progress, generate };
}
