import type { CSSProperties } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { isWindowsPlatform, type WorkView } from '../../../shared/model';
import type { EditorSession } from '../../../shared/state';

export function computeWorkbenchLayout({
  snapshot,
  view,
  position,
  frameCount,
  agentWidth,
}: {
  snapshot: WorkbenchSnapshot;
  view: WorkView;
  position: EditorSession['position'];
  frameCount: number;
  agentWidth: number | undefined;
}) {
  const resourcesCollapsed = position.resourcesCollapsed ?? true;
  const timelineExpanded = position.timelineExpanded ?? true;
  const isEmptyStudio =
    frameCount === 0 &&
    snapshot.session.messages.length === 0 &&
    view.status === 'base' &&
    resourcesCollapsed &&
    !position.agentCollapsed;
  const fusedHeader = !position.agentCollapsed && !isEmptyStudio;
  // Windows 右上角被原生最小化/最大化/关闭按钮占用，融合顶栏时将全局操作保留在左中顶栏，避免右侧 AI 导演顶栏拥挤或被遮挡。
  const fuseUtilityIntoAgent = fusedHeader && !isWindowsPlatform();
  const editorStyle: CSSProperties | undefined =
    agentWidth !== undefined && fusedHeader
      ? ({ '--agent-width': `${agentWidth}px` } as CSSProperties)
      : undefined;
  return {
    resourcesCollapsed,
    timelineExpanded,
    isEmptyStudio,
    fusedHeader,
    fuseUtilityIntoAgent,
    editorStyle,
  };
}
