import { useState, useCallback, useMemo } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';

/** 跨设置页保存的编辑位置和面板收起状态。作品数据与修改卡始终以宿主快照为准。 */
export interface EditorPosition {
  frame: number;
  courseSeekId?: string;
  selectedClipId?: string;
  prompterOpen: boolean;
  autoCursor?: boolean;
  autoZoom?: boolean;
  resourcesCollapsed?: boolean;
  timelineExpanded?: boolean;
  agentCollapsed?: boolean;
}
const INITIAL: EditorPosition = {
  frame: 0,
  prompterOpen: false,
  resourcesCollapsed: true,
  timelineExpanded: true,
};
export function workKey(view: WorkbenchSnapshot['view'] | undefined) {
  return view && view.status !== 'empty'
    ? JSON.stringify([view.workDirectory, view.work.metadata.id])
    : '';
}
/** 身份改变时在渲染子树前复位，路由历史仍由原有的内存路由持有。 */
export function useEditorSession(key: string) {
  const [saved, setSaved] = useState({ key, position: INITIAL });
  if (saved.key !== key) {
    // 录制偏好跟随窗口会话；播放头、选区和布局跟随作品。
    const { autoCursor = true, autoZoom = false } = saved.position;
    setSaved({ key, position: { ...INITIAL, autoCursor, autoZoom } });
  }
  const update = useCallback(
    (patch: Partial<EditorPosition>) => {
      setSaved((current) =>
        current.key === key ? { key, position: { ...current.position, ...patch } } : current,
      );
    },
    [key],
  );
  return useMemo(() => ({ position: saved.position, update }), [saved.position, update]);
}
export type EditorSession = ReturnType<typeof useEditorSession>;
