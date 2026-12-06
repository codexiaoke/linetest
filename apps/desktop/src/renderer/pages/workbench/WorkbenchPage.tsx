import { useState, useCallback, useRef } from 'react';
import type { CanvasSelectionContext, WorkbenchSnapshot } from '@linetest/contracts';
import { AgentPanel } from '../../features/agent';
import { ResourcePanel } from '../../features/resources';
import { TimelinePanel } from '../../features/timeline';
import { PreviewMonitor, frameImage } from '../../features/preview';
import { TopToolbar } from './TopToolbar';
import { type Send, type WorkView, viewport, frameTick } from '../../shared/model/workbench-view';
import type { EditorSession } from '../../shared/state/editor-session';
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
    <div className={s.editor}>
      <TopToolbar
        openSettings={openSettings}
        snapshot={snapshot}
        view={view}
        send={send}
        prompter={position.prompterOpen}
        togglePrompter={() => update({ prompterOpen: !position.prompterOpen })}
      />
      <ResourcePanel view={view} clip={clip} tick={tick} select={select} send={send} />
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
      <AgentPanel
        snapshot={snapshot}
        send={send}
        clip={clip}
        selection={selection}
        capturing={capturing}
        clearSelection={clearSelection}
        frame={frame}
      />
    </div>
  );
}
