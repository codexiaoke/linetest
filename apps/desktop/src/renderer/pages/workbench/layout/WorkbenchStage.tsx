import type { RefObject } from 'react';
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
  snapshot,
  view,
  clip,
  sourceClip,
  frame,
  frameCount,
  tick,
  audition,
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
  select,
  attach,
  toggleAudition,
  onOpenClipSource,
  onCloseClipSource,
  onWidthPreview,
  onWidthCommit,
  onResizingChange,
}: {
  snapshot: WorkbenchSnapshot;
  view: WorkView;
  clip: ClipView | undefined;
  sourceClip: ClipView | undefined;
  frame: number;
  frameCount: number;
  tick: number;
  audition: Audition;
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
  select: (id: string, targetFrame?: number) => void;
  attach: (ctx: CanvasSelectionContext, svg: string) => void;
  toggleAudition: (id: string, field: 'muted' | 'solo') => void;
  onOpenClipSource: (clipId: string) => void;
  onCloseClipSource: () => void;
  onWidthPreview: (width: number) => void;
  onWidthCommit: (width: number | undefined) => void;
  onResizingChange: (resizing: boolean) => void;
}) {
  const { position, update } = session;
  return (
    <>
      {!isEmptyStudio && (
        <PreviewMonitor
          audition={audition}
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
          closePrompter={() => update({ prompterOpen: false })}
        />
      )}
      {!isEmptyStudio && (
        <TimelinePanel
          hasMessages={snapshot.session.messages.length > 0}
          expanded={timelineExpanded}
          onToggleExpand={() => update({ timelineExpanded: !timelineExpanded })}
          audition={audition}
          toggleAudition={toggleAudition}
          view={view}
          tick={tick}
          clip={clip}
          seek={(value) => monitor.current?.seek(value)}
          playLoop={(start, end) => monitor.current?.playLoop(start, end)}
          select={select}
          onOpenClipSource={(target) => onOpenClipSource(target.id)}
          send={send}
        />
      )}
      {sourceClip && activeTake(sourceClip)?.payload.kind === 'custom_scene' && (
        <ClipSourceDialog
          key={sourceClip.activeTakeId}
          send={send}
          editable={view.status === 'base'}
          clip={sourceClip}
          close={onCloseClipSource}
        />
      )}
      {fusedHeader && (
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
