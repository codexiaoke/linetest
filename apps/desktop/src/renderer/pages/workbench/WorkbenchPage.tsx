import { Activity, useState, useCallback, useRef, useEffect, useEffectEvent } from 'react';
import type { CanvasSelectionContext, WorkbenchSnapshot } from '@linetest/contracts';
import { AgentPanel, useDirectorComposer } from '../../features/agent';
import { ResourcePanel } from '../../features/resources';
import { TimelinePanel } from '../../features/timeline';
import { PreviewMonitor, frameImage, type PreviewMonitorHandle } from '../../features/preview';
import { TopToolbar, ToolbarUtilityActions, type ToolbarPanel } from './TopToolbar';
import { ClipSourceDialog } from './ClipSourceDialog';
import {
  activeTake,
  DirectorComposerContext,
  isWindowsPlatform,
  type Audition,
  type Send,
  type WorkView,
  viewport,
  frameTick,
  tickFrame,
} from '../../shared/model';
import type { EditorSession } from '../../shared/state';
import s from './WorkbenchPage.module.css';

/**
 * 计算试看修改卡时的最佳起播帧：
 * - 优先定位到被修改片段中最早的起播位置；
 * - 若卡片仅调整转场，则从转场接缝前约 1 秒起播，方便立刻看清过渡效果；
 * - 未匹配到具体片段（如整片画幅切换）时回退至片头第 0 帧。
 */
export function previewStartFrame(
  snapshot: WorkbenchSnapshot,
  view: WorkView,
  cardId: string | undefined,
): number {
  if (!cardId || (view.status === 'preview' && view.planId)) return 0;
  let card:
    | Extract<
        WorkbenchSnapshot['session']['messages'][number]['items'][number],
        { kind: 'modification' }
      >['card']
    | undefined;
  for (const msg of snapshot.session.messages) {
    for (const item of msg.items) {
      if (item.kind === 'modification' && item.card.cardId === cardId) {
        card = item.card;
        break;
      }
    }
    if (card) break;
  }
  if (!card) return 0;

  const timingByClip = new Map(view.timeline.clips.map((c) => [c.clipId, c]));
  const affectedClipStarts: number[] = [];
  const transitionSeams: number[] = [];

  for (const cmd of card.commands) {
    if (cmd.type === 'add_clip') {
      const timing = timingByClip.get(cmd.clip.id);
      if (timing) affectedClipStarts.push(timing.startFrame);
    } else if (cmd.type === 'add_transition' || cmd.type === 'update_transition') {
      const toTiming = timingByClip.get(cmd.transition.toClipId);
      if (toTiming) transitionSeams.push(toTiming.startFrame);
    } else if ('clipId' in cmd) {
      const timing = timingByClip.get(cmd.clipId);
      if (timing) affectedClipStarts.push(timing.startFrame);
    }
  }

  if (affectedClipStarts.length > 0) {
    return Math.max(0, Math.min(...affectedClipStarts));
  }
  if (transitionSeams.length > 0) {
    const leadFrames = Math.max(1, Math.round(view.work.fps.numerator / view.work.fps.denominator));
    return Math.max(0, Math.min(...transitionSeams) - leadFrames);
  }
  return 0;
}

const AGENT_WIDTH_STORAGE_KEY = 'linetest.agentPanelWidth';
const AGENT_WIDTH_DEFAULT = 460;
const AGENT_WIDTH_MIN = 320;
const AGENT_WIDTH_MAX = 760;

function clampAgentWidth(width: number, viewportWidth?: number): number {
  const dynamicMax =
    viewportWidth && viewportWidth > 0
      ? Math.max(AGENT_WIDTH_MIN, Math.min(AGENT_WIDTH_MAX, Math.floor(viewportWidth * 0.56)))
      : AGENT_WIDTH_MAX;
  return Math.round(Math.min(dynamicMax, Math.max(AGENT_WIDTH_MIN, width)));
}

function readStoredAgentWidth(): number | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    const raw = window.localStorage.getItem(AGENT_WIDTH_STORAGE_KEY);
    if (!raw) return undefined;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampAgentWidth(parsed, window.innerWidth) : undefined;
  } catch {
    return undefined;
  }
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
}: {
  snapshot: WorkbenchSnapshot;
  view: WorkView;
  send: Send;
  report: (e: unknown) => void;
  session: EditorSession;
  openSettings: () => void;
  openRecognitionSettings?: () => void;
  captureOpen: boolean;
  onCaptureOpenChange: (open: boolean) => void;
}) {
  const [selection, setSelection] = useState<CanvasSelectionContext>();
  const [agentWidth, setAgentWidth] = useState<number | undefined>(readStoredAgentWidth);
  const [resizingAgent, setResizingAgent] = useState(false);
  const editorRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  useEffect(() => {
    const onResize = () => {
      setAgentWidth((current) =>
        current === undefined ? undefined : clampAgentWidth(current, window.innerWidth),
      );
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const persistAgentWidth = useCallback((next: number | undefined) => {
    setAgentWidth(next);
    try {
      if (next === undefined) window.localStorage.removeItem(AGENT_WIDTH_STORAGE_KEY);
      else window.localStorage.setItem(AGENT_WIDTH_STORAGE_KEY, String(next));
    } catch {
      // 隐私模式或存储受限时忽略持久化
    }
  }, []);

  const [audition, setAudition] = useState<Audition>(() => new Map());
  function toggleAudition(id: string, field: 'muted' | 'solo') {
    setAudition((current) => {
      const track = current.get(id);
      const next = new Map(current);
      next.set(id, { ...track, [field]: !track?.[field] });
      return next;
    });
  }
  const [capturing, setCapturing] = useState(false);
  const [sourceClipId, setSourceClipId] = useState<string | null>(null);
  const [toolbarPanel, setToolbarPanel] = useState<ToolbarPanel>(null);
  const capture = useRef(0);
  const monitor = useRef<PreviewMonitorHandle>(null);
  const frameCount = view.timeline.clips.reduce((end, c) => Math.max(end, c.endFrame), 0);
  const { position, update } = session;
  const revealDirector = useCallback(() => {
    if (position.agentCollapsed) update({ agentCollapsed: false });
  }, [position.agentCollapsed, update]);
  const composer = useDirectorComposer(revealDirector);
  const setFrame = useCallback((frame: number) => update({ frame }), [update]);
  const frame = Math.min(position.frame, Math.max(0, frameCount - 1));
  const clip = view.work.tracks
    .flatMap((t) => t.clips)
    .find((c) => c.id === position.selectedClipId);
  const sourceClip = sourceClipId
    ? view.work.tracks.flatMap((t) => t.clips).find((c) => c.id === sourceClipId)
    : undefined;
  const clearSelection = useCallback(() => {
    capture.current++;
    setSelection(undefined);
    setCapturing(false);
  }, []);
  function select(id: string, frame?: number) {
    update({ selectedClipId: id });
    if (frame !== undefined) monitor.current?.seek(frame);
  }
  const previousCapture = useRef(snapshot.lastCapturedClipId);
  const selectCaptured = useEffectEvent((id: string) => {
    const timing = view.timeline.clips.find((item) => item.clipId === id);
    if (timing) select(id, timing.startFrame);
  });
  // 只响应本次入轨回执；取消、重拍、撤销或切回设置页均保留创作者自己的选区。
  useEffect(() => {
    const id = snapshot.lastCapturedClipId;
    if (id && id !== previousCapture.current) selectCaptured(id);
    previousCapture.current = id;
  }, [snapshot.lastCapturedClipId]);
  const seekCourseHit = useEffectEvent((id: string, tick: number) => {
    if (position.courseSeekId === id) return;
    monitor.current?.seek(tickFrame(tick, view.work.fps));
    update({ courseSeekId: id });
  });
  const { pendingSeekId, pendingSeekTick } = snapshot;
  useEffect(() => {
    if (pendingSeekId && pendingSeekTick !== undefined)
      seekCourseHit(pendingSeekId, pendingSeekTick);
  }, [pendingSeekId, pendingSeekTick]);
  const previewCardId = view.status === 'preview' ? (view.cardId ?? view.planId) : undefined;
  const previousPreviewCard = useRef(previewCardId);
  const syncPreviewPlayback = useEffectEvent((cardId: string | undefined) => {
    if (cardId) {
      monitor.current?.playFrom(previewStartFrame(snapshot, view, cardId));
    } else {
      monitor.current?.pause();
    }
  });
  // 进入新修改卡试看时自动定位到受影响起点并开始播放，退出试看或接受/拒绝后自动暂停。
  useEffect(() => {
    if (previewCardId !== previousPreviewCard.current) {
      syncPreviewPlayback(previewCardId);
    }
    previousPreviewCard.current = previewCardId;
  }, [previewCardId]);
  async function attach(ctx: CanvasSelectionContext, svg: string) {
    const version = ++capture.current;
    setSelection(ctx);
    setCapturing(true);
    const image = await frameImage(svg, viewport(ctx.aspectRatio));
    if (version === capture.current) {
      setCapturing(false);
      if (image) setSelection({ ...ctx, image });
    }
  }
  const tick = frameTick(frame, view.work.fps);
  const resourcesCollapsed = position.resourcesCollapsed ?? true;
  const timelineExpanded = position.timelineExpanded ?? true;
  const isEmptyStudio =
    frameCount === 0 &&
    snapshot.session.messages.length === 0 &&
    view.status === 'base' &&
    resourcesCollapsed &&
    !position.agentCollapsed;
  const isWin = isWindowsPlatform();
  const fusedHeader = !position.agentCollapsed && !isEmptyStudio;
  // Windows 右上角被原生最小化/最大化/关闭按钮占用，融合顶栏时将全局操作保留在左中顶栏，避免右侧 AI 导演顶栏拥挤或被遮挡。
  const fuseUtilityIntoAgent = fusedHeader && !isWin;
  const utilityActions = fuseUtilityIntoAgent ? (
    <ToolbarUtilityActions
      snapshot={snapshot}
      view={view}
      send={send}
      session={session}
      openSettings={openSettings}
      frame={frame}
      frameCount={frameCount}
      onOpenPanel={setToolbarPanel}
    />
  ) : undefined;
  const editor = (
    <div
      ref={editorRef}
      className={s.editor}
      style={
        agentWidth !== undefined && !position.agentCollapsed && !isEmptyStudio
          ? ({ '--agent-width': `${agentWidth}px` } as React.CSSProperties)
          : undefined
      }
      data-aspect={view.work.aspectRatio}
      data-empty-studio={isEmptyStudio || undefined}
      data-fused-header={fusedHeader || undefined}
      data-timeline-expanded={timelineExpanded || undefined}
      data-resources-collapsed={resourcesCollapsed}
      data-agent-collapsed={position.agentCollapsed}
      data-agent-resizing={resizingAgent || undefined}
    >
      {/* 录屏选择器接管模态层时，卸载顶栏旧弹窗及其 inert 与焦点控制。 */}
      <TopToolbar
        key={captureOpen ? 'capture' : 'toolbar'}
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
        onPanelChange={setToolbarPanel}
        hideRightActions={fuseUtilityIntoAgent}
        ownsRightEdge={!fusedHeader}
      />
      <ResourcePanel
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
        collapsed={resourcesCollapsed}
        onToggleCollapse={() => update({ resourcesCollapsed: !resourcesCollapsed })}
      />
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
          attach={(ctx, svg) => void attach(ctx, svg).catch(report)}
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
          onOpenClipSource={(target) => setSourceClipId(target.id)}
          send={send}
        />
      )}
      {sourceClip && activeTake(sourceClip)?.payload.kind === 'custom_scene' && (
        <ClipSourceDialog clip={sourceClip} close={() => setSourceClipId(null)} />
      )}
      {!position.agentCollapsed && !isEmptyStudio && (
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
          onDoubleClick={() => persistAgentWidth(undefined)}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            const sidebar = editorRef.current?.querySelector('#agent-sidebar');
            const currentW =
              sidebar instanceof HTMLElement
                ? sidebar.getBoundingClientRect().width
                : (agentWidth ?? AGENT_WIDTH_DEFAULT);
            dragRef.current = { startX: e.clientX, startWidth: currentW };
            setResizingAgent(true);
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const drag = dragRef.current;
            if (!drag) return;
            const delta = drag.startX - e.clientX;
            const next = clampAgentWidth(drag.startWidth + delta, window.innerWidth);
            setAgentWidth(next);
          }}
          onPointerUp={(e) => {
            const drag = dragRef.current;
            if (!drag) return;
            dragRef.current = null;
            setResizingAgent(false);
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
            const delta = drag.startX - e.clientX;
            persistAgentWidth(clampAgentWidth(drag.startWidth + delta, window.innerWidth));
          }}
          onPointerCancel={() => {
            dragRef.current = null;
            setResizingAgent(false);
          }}
          onKeyDown={(e) => {
            const base = agentWidth ?? AGENT_WIDTH_DEFAULT;
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              persistAgentWidth(clampAgentWidth(base + 24, window.innerWidth));
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              persistAgentWidth(clampAgentWidth(base - 24, window.innerWidth));
            } else if (e.key === 'Home') {
              e.preventDefault();
              persistAgentWidth(undefined);
            }
          }}
        >
          <span className={s.agentResizerLine} aria-hidden="true" />
        </div>
      )}
      <Activity mode={position.agentCollapsed ? 'hidden' : 'visible'}>
        <AgentPanel
          composer={composer}
          focusedStudio={isEmptyStudio}
          fusedHeader={fusedHeader}
          headerActions={utilityActions}
          pauseForVoice={() => monitor.current?.pause() ?? false}
          snapshot={snapshot}
          send={send}
          clip={clip}
          selection={selection}
          capturing={capturing}
          clearSelection={clearSelection}
          frame={frame}
        />
      </Activity>
    </div>
  );
  return <DirectorComposerContext value={composer.api}>{editor}</DirectorComposerContext>;
}
