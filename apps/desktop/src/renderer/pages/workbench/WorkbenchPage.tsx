import { Activity, useCallback, useRef, useState } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { AgentPanel, useDirectorComposer } from '../../features/agent';
import type { PreviewMonitorHandle } from '../../features/preview';
import { ResourcePanel } from '../../features/resources';
import {
  DirectorComposerContext,
  frameTick,
  type DraftReference,
  type Send,
  type WorkView,
} from '../../shared/model';
import type { EditorSession } from '../../shared/state';
import { previewStartFrame } from './layout/preview-start-frame';
import { useAgentPanelWidth } from './layout/useAgentPanelWidth';
import { useWorkbenchCanvasState } from './layout/useWorkbenchCanvasState';
import { useWorkbenchSync } from './layout/useWorkbenchSync';
import { computeWorkbenchLayout } from './layout/workbench-layout';
import { useToolbarSnapshot } from './toolbar/useToolbarSnapshot';
import { WorkbenchStage } from './layout/WorkbenchStage';
import { TopToolbar, ToolbarUtilityActions, useToolbarPanel } from './TopToolbar';
import s from './WorkbenchPage.module.css';

export { previewStartFrame };

function findClipById(view: WorkView, id: string | null | undefined) {
  if (!id) return undefined;
  return view.work.tracks.flatMap((t) => t.clips).find((c) => c.id === id);
}

interface WorkbenchPageProps {
  inSettings?: boolean;
  snapshot: WorkbenchSnapshot;
  view: WorkView;
  send: Send;
  report: (e: unknown) => void;
  session: EditorSession;
  openSettings: () => void;
  openRecognitionSettings?: () => void;
  captureOpen: boolean;
  onCaptureOpenChange: (open: boolean) => void;
}

function useWorkbenchControls(
  session: EditorSession,
  monitor: React.RefObject<PreviewMonitorHandle | null>,
  onCaptureOpenChange: (open: boolean) => void,
) {
  const { position, update } = session;
  const revealDirector = useCallback(() => {
    if (position.agentCollapsed) update({ agentCollapsed: false });
  }, [position.agentCollapsed, update]);
  const composer = useDirectorComposer(revealDirector);
  const setFrame = useCallback((frame: number) => update({ frame }), [update]);

  const seek = useCallback((value: number) => monitor.current?.seek(value), [monitor]);
  const select = useCallback(
    (id: string, targetFrame?: number) => {
      update({ selectedClipId: id });
      if (targetFrame !== undefined) seek(targetFrame);
    },
    [update, seek],
  );

  const { api } = composer;
  const suggestTemplate = useCallback(
    (prompt: string, reference?: DraftReference) => {
      if (reference) api.addReference(reference);
      api.suggest(prompt);
    },
    [api],
  );
  const openCapture = useCallback(() => onCaptureOpenChange(true), [onCaptureOpenChange]);
  const toggleResources = useCallback(
    () => update({ resourcesCollapsed: !(position.resourcesCollapsed ?? true) }),
    [update, position.resourcesCollapsed],
  );
  return { composer, seek, select, setFrame, suggestTemplate, openCapture, toggleResources };
}

/** 三栏共享同一编辑位置；临时画布选区及截图仅属于当前挂载的作品。 */
export function WorkbenchPage({
  inSettings = false,
  snapshot,
  view,
  send,
  report,
  session,
  openSettings,
  openRecognitionSettings,
  captureOpen,
  onCaptureOpenChange,
}: WorkbenchPageProps) {
  const [sourceClipId, setSourceClipId] = useState<string | null>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const monitor = useRef<PreviewMonitorHandle>(null);
  const { toolbarPanel, changePanel } = useToolbarPanel(captureOpen, editorRef);

  const canvas = useWorkbenchCanvasState();
  const width = useAgentPanelWidth();
  const { agentWidth } = width;
  const { position } = session;
  const { composer, seek, select, setFrame, suggestTemplate, openCapture, toggleResources } =
    useWorkbenchControls(session, monitor, onCaptureOpenChange);
  const frameCount = view.timeline.clips.reduce((end, c) => Math.max(end, c.endFrame), 0);
  const frame = Math.min(position.frame, Math.max(0, frameCount - 1));
  const clip = findClipById(view, position.selectedClipId);
  const sourceClip = findClipById(view, sourceClipId);
  const tick = frameTick(frame, view.work.fps);

  useWorkbenchSync({ snapshot, view, session, monitor, onSelectClip: select });

  const layout = computeWorkbenchLayout({ snapshot, view, position, frameCount, agentWidth });
  const toolbar = useToolbarSnapshot(snapshot, view);
  const { attach } = canvas;
  const attachSelection = useCallback(
    (...args: Parameters<typeof attach>) => void attach(...args).catch(report),
    [attach, report],
  );
  const toolbarProps = { snapshot: toolbar, view, send, session, openSettings, frame, frameCount };
  const utilityActions = layout.fuseUtilityIntoAgent ? (
    <ToolbarUtilityActions {...toolbarProps} onOpenPanel={changePanel} />
  ) : undefined;

  return (
    <DirectorComposerContext value={composer.api}>
      <div
        ref={editorRef}
        className={s.editor}
        style={layout.editorStyle}
        data-aspect={view.work.aspectRatio}
        data-empty-studio={layout.isEmptyStudio || undefined}
        data-fused-header={layout.fusedHeader || undefined}
        data-timeline-expanded={layout.timelineExpanded || undefined}
        data-resources-collapsed={layout.resourcesCollapsed}
        data-agent-collapsed={position.agentCollapsed}
        data-agent-resizing={width.resizingAgent || undefined}
      >
        {!inSettings && (
          <TopToolbar
            {...toolbarProps}
            tick={tick}
            captureOpen={captureOpen}
            onCaptureOpenChange={onCaptureOpenChange}
            panel={toolbarPanel}
            onPanelChange={changePanel}
            hideRightActions={layout.fuseUtilityIntoAgent}
            ownsRightEdge={!layout.fusedHeader}
          />
        )}
        {!inSettings && (
          <ResourcePanel
            templates={snapshot.templates}
            templateNotice={snapshot.templateNotice}
            onUseTemplateWithDirector={suggestTemplate}
            importNotice={snapshot.importNotice}
            assetAnalysis={snapshot.assetAnalysis}
            openRecognitionSettings={openRecognitionSettings}
            view={view}
            clip={clip}
            tick={tick}
            select={select}
            seek={seek}
            send={send}
            plugins={snapshot.plugins}
            speechProfiles={snapshot.speechProfiles}
            activeSpeechProfileId={snapshot.activeSpeechProfileId}
            onOpenCapture={openCapture}
            collapsed={layout.resourcesCollapsed}
            onToggleCollapse={toggleResources}
          />
        )}
        <WorkbenchStage
          inSettings={inSettings}
          snapshot={snapshot}
          view={view}
          clip={clip}
          sourceClip={sourceClip}
          frame={frame}
          frameCount={frameCount}
          tick={tick}
          audition={canvas.audition}
          selection={canvas.selection}
          isEmptyStudio={layout.isEmptyStudio}
          timelineExpanded={layout.timelineExpanded}
          fusedHeader={layout.fusedHeader}
          session={session}
          monitor={monitor}
          editorRef={editorRef}
          agentWidth={agentWidth}
          resizingAgent={width.resizingAgent}
          send={send}
          report={report}
          setFrame={setFrame}
          select={select}
          seek={seek}
          attach={attachSelection}
          toggleAudition={canvas.toggleAudition}
          onOpenClipSource={setSourceClipId}
          onCloseClipSource={() => setSourceClipId(null)}
          onWidthPreview={width.setAgentWidth}
          onWidthCommit={width.persistAgentWidth}
          onResizingChange={width.setResizingAgent}
        />
        {!inSettings && (
          <Activity mode={position.agentCollapsed ? 'hidden' : 'visible'}>
            <AgentPanel
              seek={seek}
              select={select}
              composer={composer}
              focusedStudio={layout.isEmptyStudio}
              fusedHeader={layout.fusedHeader}
              headerActions={utilityActions}
              pauseForVoice={() => monitor.current?.pause() ?? false}
              snapshot={snapshot}
              send={send}
              clip={clip}
              selection={canvas.selection}
              capturing={canvas.capturing}
              clearSelection={canvas.clearSelection}
              frame={frame}
            />
          </Activity>
        )}
      </div>
    </DirectorComposerContext>
  );
}
