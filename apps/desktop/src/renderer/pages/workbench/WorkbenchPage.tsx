import { Activity, useState, useCallback, useRef, useEffect, useEffectEvent } from 'react';
import type { CanvasSelectionContext, WorkbenchSnapshot } from '@linetest/contracts';
import { AgentPanel, useDirectorComposer } from '../../features/agent';
import { ResourcePanel } from '../../features/resources';
import { TimelinePanel } from '../../features/timeline';
import { PreviewMonitor, frameImage, type PreviewMonitorHandle } from '../../features/preview';
import { TopToolbar } from './TopToolbar';
import { ClipSourceDialog } from './ClipSourceDialog';
import {
  activeTake,
  DirectorComposerContext,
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
  const editor = (
    <div
      className={s.editor}
      data-resources-collapsed={position.resourcesCollapsed}
      data-agent-collapsed={position.agentCollapsed}
    >
      {/* 录屏选择器接管模态层时，卸载顶栏旧弹窗及其 inert 与焦点控制。 */}
      <TopToolbar
        key={captureOpen ? 'capture' : 'toolbar'}
        frame={frame}
        tick={tick}
        openSettings={openSettings}
        snapshot={snapshot}
        view={view}
        send={send}
        session={session}
        captureOpen={captureOpen}
        onCaptureOpenChange={onCaptureOpenChange}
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
        collapsed={position.resourcesCollapsed ?? false}
        onToggleCollapse={() => update({ resourcesCollapsed: !position.resourcesCollapsed })}
      />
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
      <TimelinePanel
        hasMessages={snapshot.session.messages.length > 0}
        audition={audition}
        toggleAudition={toggleAudition}
        view={view}
        tick={tick}
        clip={clip}
        seek={(value) => monitor.current?.seek(value)}
        select={select}
        onOpenClipSource={(target) => setSourceClipId(target.id)}
        send={send}
      />
      {sourceClip && activeTake(sourceClip)?.payload.kind === 'custom_scene' && (
        <ClipSourceDialog clip={sourceClip} close={() => setSourceClipId(null)} />
      )}
      <Activity mode={position.agentCollapsed ? 'hidden' : 'visible'}>
        <AgentPanel
          composer={composer}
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
