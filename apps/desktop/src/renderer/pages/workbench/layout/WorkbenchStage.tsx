import { useState, useCallback, type RefObject } from 'react';
import type { CanvasSelectionContext, WorkbenchSnapshot } from '@linetest/contracts';
import { PreviewMonitor, type PreviewMonitorHandle } from '../../../features/preview';
import { TimelinePanel } from '../../../features/timeline';
import {
  activeTake,
  type Audition,
  type ClipView,
  type Send,
  type WorkView,
} from '../../../shared/model';
import type { EditorSession } from '../../../shared/state';
import { ClipSourceDialog } from '../ClipSourceDialog';
import { AgentPanelResizer } from './AgentPanelResizer';

/** 工作台中央预览、时间轴、自定义画面源码弹窗与 AI 导演栏调宽分隔条。 */
export function WorkbenchStage({
  inSettings,
  snapshot,
  view,
  clip,
  sourceClip,
  frame,
  frameCount,
  tick,
  audition,
  selection,
  isEmptyStudio,
  timelineExpanded,
  fusedHeader,
  session,
  monitor,
  editorRef,
  agentWidth,
  resizingAgent,
  send,
  report,
  setFrame,
  seek,
  select,
  attach,
  toggleAudition,
  onOpenClipSource,
  onCloseClipSource,
  onWidthPreview,
  onWidthCommit,
  onResizingChange,
}: {
  inSettings: boolean;
  snapshot: WorkbenchSnapshot;
  view: WorkView;
  clip: ClipView | undefined;
  sourceClip: ClipView | undefined;
  frame: number;
  frameCount: number;
  tick: number;
  audition: Audition;
  selection: CanvasSelectionContext | undefined;
  isEmptyStudio: boolean;
  timelineExpanded: boolean;
  fusedHeader: boolean;
  session: EditorSession;
  monitor: RefObject<PreviewMonitorHandle | null>;
  editorRef: RefObject<HTMLDivElement | null>;
  agentWidth: number | undefined;
  resizingAgent: boolean;
  send: Send;
  report: (e: unknown) => void;
  setFrame: (frame: number) => void;
  seek: (frame: number) => void;
  select: (id: string, targetFrame?: number) => void;
  attach: (ctx: CanvasSelectionContext, svg: string) => void;
  toggleAudition: (id: string, field: 'muted' | 'solo') => void;
  onOpenClipSource: (clipId: string) => void;
  onCloseClipSource: () => void;
  onWidthPreview: (width: number) => void;
  onWidthCommit: (width: number | undefined) => void;
  onResizingChange: (resizing: boolean) => void;
}) {
  const [scrubbing, setScrubbing] = useState(false);
  const { position, update } = session;
  const closePrompter = useCallback(() => update({ prompterOpen: false }), [update]);
  const toggleExpand = useCallback(
    () => update({ timelineExpanded: !timelineExpanded }),
    [update, timelineExpanded],
  );
  const playLoop = useCallback(
    (start: number, end: number) => monitor.current?.playLoop(start, end),
    [monitor],
  );
  const openSource = useCallback(
    (target: ClipView) => onOpenClipSource(target.id),
    [onOpenClipSource],
  );
  return (
    <>
      {/* 隐藏的时间轴由 Activity 停用全部副作用。预览单独卸载，释放解码器并清除起播时钟。 */}
      {!inSettings && !isEmptyStudio && (
        <PreviewMonitor
          scrubbing={scrubbing}
          audition={audition}
          selection={selection}
          view={view}
          clip={clip}
          ref={monitor}
          frame={frame}
          frameCount={frameCount}
          setFrame={setFrame}
          send={send}
          portraitWarnings={snapshot.portraitWarnings}
          report={report}
          pick={select}
          attach={attach}
          prompter={position.prompterOpen}
          closePrompter={closePrompter}
        />
      )}
      {!isEmptyStudio && (
        <TimelinePanel
          onScrubbingChange={setScrubbing}
          hasMessages={snapshot.session.messages.length > 0}
          expanded={timelineExpanded}
          onToggleExpand={toggleExpand}
          audition={audition}
          toggleAudition={toggleAudition}
          view={view}
          tick={tick}
          clip={clip}
          seek={seek}
          playLoop={playLoop}
          select={select}
          onOpenClipSource={openSource}
          send={send}
        />
      )}
      {!inSettings && sourceClip && activeTake(sourceClip)?.payload.kind === 'custom_scene' && (
        <ClipSourceDialog
          key={sourceClip.activeTakeId}
          send={send}
          editable={view.status === 'base'}
          clip={sourceClip}
          close={onCloseClipSource}
        />
      )}
      {!inSettings && fusedHeader && (
        <AgentPanelResizer
          editorRef={editorRef}
          agentWidth={agentWidth}
          resizingAgent={resizingAgent}
          onWidthPreview={onWidthPreview}
          onWidthCommit={onWidthCommit}
          onResizingChange={onResizingChange}
        />
      )}
    </>
  );
}
