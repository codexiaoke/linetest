import { Activity, useCallback, useRef, useState, type CSSProperties } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { AgentPanel, useDirectorComposer } from '../../features/agent';
import type { PreviewMonitorHandle } from '../../features/preview';
import { ResourcePanel } from '../../features/resources';
import {
  DirectorComposerContext,
  frameTick,
  isWindowsPlatform,
  type Send,
  type WorkView,
} from '../../shared/model';
import type { EditorSession } from '../../shared/state';
import { previewStartFrame } from './layout/preview-start-frame';
import { useAgentPanelWidth } from './layout/useAgentPanelWidth';
import { useWorkbenchCanvasState } from './layout/useWorkbenchCanvasState';
import { useWorkbenchSync } from './layout/useWorkbenchSync';
import { WorkbenchStage } from './layout/WorkbenchStage';
import { TopToolbar, ToolbarUtilityActions, useToolbarPanel } from './TopToolbar';
import s from './WorkbenchPage.module.css';

export { previewStartFrame };

function findClipById(view: WorkView, id: string | null | undefined) {
  if (!id) return undefined;
  return view.work.tracks.flatMap((t) => t.clips).find((c) => c.id === id);
}

function computeWorkbenchLayout({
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

interface WorkbenchPageProps {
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

/** 三栏共享同一编辑位置；临时画布选区及截图仅属于当前挂载的作品。 */
export function WorkbenchPage({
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
  const { position, update } = session;
  const revealDirector = useCallback(() => {
    if (position.agentCollapsed) update({ agentCollapsed: false });
  }, [position.agentCollapsed, update]);
  const composer = useDirectorComposer(revealDirector);
  const setFrame = useCallback((frame: number) => update({ frame }), [update]);

  const frameCount = view.timeline.clips.reduce((end, c) => Math.max(end, c.endFrame), 0);
  const frame = Math.min(position.frame, Math.max(0, frameCount - 1));
  const clip = findClipById(view, position.selectedClipId);
  const sourceClip = findClipById(view, sourceClipId);
  const tick = frameTick(frame, view.work.fps);

  function select(id: string, targetFrame?: number) {
    update({ selectedClipId: id });
    if (targetFrame !== undefined) monitor.current?.seek(targetFrame);
  }

  useWorkbenchSync({ snapshot, view, session, monitor, onSelectClip: select });

  const layout = computeWorkbenchLayout({ snapshot, view, position, frameCount, agentWidth });
  const utilityActions = layout.fuseUtilityIntoAgent ? (
    <ToolbarUtilityActions
      snapshot={snapshot}
      view={view}
      send={send}
      session={session}
      openSettings={openSettings}
      frame={frame}
      frameCount={frameCount}
      onOpenPanel={changePanel}
    />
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
        <TopToolbar
          frame={frame}
          frameCount={frameCount}
          tick={tick}
          openSettings={openSettings}
          snapshot={snapshot}
          view={view}
          send={send}
          session={session}
          captureOpen={captureOpen}
          onCaptureOpenChange={onCaptureOpenChange}
          panel={toolbarPanel}
          onPanelChange={changePanel}
          hideRightActions={layout.fuseUtilityIntoAgent}
          ownsRightEdge={!layout.fusedHeader}
        />
        <ResourcePanel
          templates={snapshot.templates}
          templateNotice={snapshot.templateNotice}
          onUseTemplateWithDirector={(prompt, reference) => {
            if (reference) composer.api.addReference(reference);
            composer.api.suggest(prompt);
          }}
          importNotice={snapshot.importNotice}
          assetAnalysis={snapshot.assetAnalysis}
          openRecognitionSettings={openRecognitionSettings}
          view={view}
          clip={clip}
          tick={tick}
          select={select}
          seek={(value) => monitor.current?.seek(value)}
          send={send}
          plugins={snapshot.plugins}
          speechProfiles={snapshot.speechProfiles}
          activeSpeechProfileId={snapshot.activeSpeechProfileId}
          onOpenCapture={() => onCaptureOpenChange(true)}
          collapsed={layout.resourcesCollapsed}
          onToggleCollapse={() => update({ resourcesCollapsed: !layout.resourcesCollapsed })}
        />
        <WorkbenchStage
          snapshot={snapshot}
          view={view}
          clip={clip}
          sourceClip={sourceClip}
          frame={frame}
          frameCount={frameCount}
          tick={tick}
          audition={canvas.audition}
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
          attach={(ctx, svg) => void canvas.attach(ctx, svg).catch(report)}
          toggleAudition={canvas.toggleAudition}
          onOpenClipSource={setSourceClipId}
          onCloseClipSource={() => setSourceClipId(null)}
          onWidthPreview={width.setAgentWidth}
          onWidthCommit={width.persistAgentWidth}
          onResizingChange={width.setResizingAgent}
        />
        <Activity mode={position.agentCollapsed ? 'hidden' : 'visible'}>
          <AgentPanel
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
      </div>
    </DirectorComposerContext>
  );
}
