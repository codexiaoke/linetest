import { Activity, useState, useCallback, useRef, useEffect, useEffectEvent } from 'react';
import type { CanvasSelectionContext, WorkbenchSnapshot } from '@linetest/contracts';
import { AgentPanel } from '../../features/agent';
import { ResourcePanel } from '../../features/resources';
import { TimelinePanel } from '../../features/timeline';
import { PreviewMonitor, frameImage } from '../../features/preview';
import { TopToolbar } from './TopToolbar';
import { type Send, type WorkView, viewport, frameTick } from '../../shared/model';
import type { EditorSession } from '../../shared/state';
import s from './WorkbenchPage.module.css';

/** 三栏共享同一编辑位置；临时画布选区及截图仅属于当前挂载的作品。 */
export function WorkbenchPage({
  snapshot,
  view,
  send,
  report,
  session,
  openSettings,
}: {
  snapshot: WorkbenchSnapshot;
  view: WorkView;
  send: Send;
  report: (e: unknown) => void;
  session: EditorSession;
  openSettings: () => void;
}) {
  const [selection, setSelection] = useState<CanvasSelectionContext>();
  const [capturing, setCapturing] = useState(false);
  const [captureDialogOpen, setCaptureDialogOpen] = useState(false);
  const capture = useRef(0);
  const monitor = useRef<{ seek: (frame: number) => void }>(null);
  const frameCount = view.timeline.clips.reduce((end, c) => Math.max(end, c.endFrame), 0);
  const { position, update } = session;
  const setFrame = useCallback((frame: number) => update({ frame }), [update]);
  const frame = Math.min(position.frame, Math.max(0, frameCount - 1));
  const clip = view.work.tracks
    .flatMap((t) => t.clips)
    .find((c) => c.id === position.selectedClipId);
  const clearSelection = useCallback(() => {
    capture.current++;
    setSelection(undefined);
    setCapturing(false);
  }, []);
  function select(id: string, frame?: number) {
    clearSelection();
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
  return (
    <div
      className={s.editor}
      data-resources-collapsed={position.resourcesCollapsed}
      data-agent-collapsed={position.agentCollapsed}
    >
      <TopToolbar
        tick={tick}
        openSettings={openSettings}
        snapshot={snapshot}
        view={view}
        send={send}
        session={session}
        captureOpen={captureDialogOpen}
        onCaptureOpenChange={setCaptureDialogOpen}
      />
      <ResourcePanel
        view={view}
        clip={clip}
        tick={tick}
        select={select}
        seek={(value) => monitor.current?.seek(value)}
        send={send}
        onOpenCapture={() => setCaptureDialogOpen(true)}
        collapsed={position.resourcesCollapsed ?? false}
        onToggleCollapse={() => update({ resourcesCollapsed: !position.resourcesCollapsed })}
      />
      <PreviewMonitor
        view={view}
        clip={clip}
        ref={monitor}
        frame={frame}
        frameCount={frameCount}
        setFrame={setFrame}
        send={send}
        report={report}
        pick={select}
        attach={(ctx, svg) => void attach(ctx, svg).catch(report)}
        prompter={position.prompterOpen}
        closePrompter={() => update({ prompterOpen: false })}
      />
      <TimelinePanel
        view={view}
        tick={tick}
        clip={clip}
        seek={(value) => monitor.current?.seek(value)}
        select={select}
        send={send}
      />
      <Activity mode={position.agentCollapsed ? 'hidden' : 'visible'}>
        <AgentPanel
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
}
