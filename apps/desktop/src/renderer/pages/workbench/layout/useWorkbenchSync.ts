import { useEffect, useEffectEvent, useRef, type RefObject } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { PreviewMonitorHandle } from '../../../features/preview';
import { tickFrame, type WorkView } from '../../../shared/model';
import type { EditorSession } from '../../../shared/state';
import { previewStartFrame } from './preview-start-frame';

/** 协调录屏入轨定位、跨集跳转定位以及修改卡试看的自动起播与暂停。 */
export function useWorkbenchSync({
  snapshot,
  view,
  session,
  monitor,
  onSelectClip,
}: {
  snapshot: WorkbenchSnapshot;
  view: WorkView;
  session: EditorSession;
  monitor: RefObject<PreviewMonitorHandle | null>;
  onSelectClip: (id: string, frame?: number) => void;
}) {
  const { position, update } = session;

  const previousCapture = useRef(snapshot.lastCapturedClipId);
  const selectCaptured = useEffectEvent((id: string) => {
    const timing = view.timeline.clips.find((item) => item.clipId === id);
    if (timing) onSelectClip(id, timing.startFrame);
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
    if (pendingSeekId && pendingSeekTick !== undefined) {
      seekCourseHit(pendingSeekId, pendingSeekTick);
    }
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
}
