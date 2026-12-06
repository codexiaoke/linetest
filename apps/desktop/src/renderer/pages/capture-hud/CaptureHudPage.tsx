import type { WorkbenchSnapshot } from '@linetest/contracts';
import { RecordingBar } from '../../features/capture';
import type { Send } from '../../shared/model';
import s from './CaptureHudPage.module.css';

/** 独立悬浮窗只订阅当前拍摄和作品快照，不挂载时间轴、视频预览或智能体面板。 */
export function CaptureHudPage({ snapshot, send }: { snapshot: WorkbenchSnapshot; send: Send }) {
  const { capture, view } = snapshot;
  if (view.status === 'empty' || capture.status === 'idle') return null;
  return (
    <div className={s.page}>
      <RecordingBar
        floating
        capture={capture}
        view={view}
        tick={snapshot.captureInsertAtTick ?? 0}
        send={send}
      />
    </div>
  );
}
