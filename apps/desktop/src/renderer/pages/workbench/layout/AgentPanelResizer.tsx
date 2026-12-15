import { useRef, type RefObject } from 'react';
import s from '../WorkbenchPage.module.css';
import {
  AGENT_WIDTH_DEFAULT,
  AGENT_WIDTH_MAX,
  AGENT_WIDTH_MIN,
  clampAgentWidth,
} from './useAgentPanelWidth';

/** 右侧 AI 导演栏拖拽与键盘调宽分隔条，双击或按 Home 恢复默认宽度。 */
export function AgentPanelResizer({
  editorRef,
  agentWidth,
  resizingAgent,
  onWidthPreview,
  onWidthCommit,
  onResizingChange,
}: {
  editorRef: RefObject<HTMLDivElement | null>;
  agentWidth: number | undefined;
  resizingAgent: boolean;
  onWidthPreview: (width: number) => void;
  onWidthCommit: (width: number | undefined) => void;
  onResizingChange: (resizing: boolean) => void;
}) {
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="拖动调整 AI 导演面板宽度（双击恢复默认）"
      aria-valuemin={AGENT_WIDTH_MIN}
      aria-valuemax={AGENT_WIDTH_MAX}
      aria-valuenow={agentWidth ?? AGENT_WIDTH_DEFAULT}
      title="拖动调整宽度（双击恢复默认）"
      className={s.agentResizer}
      data-resizing={resizingAgent || undefined}
      onDoubleClick={() => onWidthCommit(undefined)}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const sidebar = editorRef.current?.querySelector('#agent-sidebar');
        const currentW =
          sidebar instanceof HTMLElement
            ? sidebar.getBoundingClientRect().width
            : (agentWidth ?? AGENT_WIDTH_DEFAULT);
        dragRef.current = { startX: e.clientX, startWidth: currentW };
        onResizingChange(true);
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const drag = dragRef.current;
        if (!drag) return;
        const delta = drag.startX - e.clientX;
        onWidthPreview(clampAgentWidth(drag.startWidth + delta, window.innerWidth));
      }}
      onPointerUp={(e) => {
        const drag = dragRef.current;
        if (!drag) return;
        dragRef.current = null;
        onResizingChange(false);
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        const delta = drag.startX - e.clientX;
        onWidthCommit(clampAgentWidth(drag.startWidth + delta, window.innerWidth));
      }}
      onPointerCancel={() => {
        dragRef.current = null;
        onResizingChange(false);
      }}
      onKeyDown={(e) => {
        const base = agentWidth ?? AGENT_WIDTH_DEFAULT;
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          onWidthCommit(clampAgentWidth(base + 24, window.innerWidth));
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          onWidthCommit(clampAgentWidth(base - 24, window.innerWidth));
        } else if (e.key === 'Home') {
          e.preventDefault();
          onWidthCommit(undefined);
        }
      }}
    >
      <span className={s.agentResizerLine} aria-hidden="true" />
    </div>
  );
}
