import type { ToolbarSnapshot } from './useToolbarSnapshot';
import { RecordingBar } from '../../../features/capture';
import type { Send, WorkView } from '../../../shared/model';
import type { EditorSession } from '../../../shared/state';
import { CreateWorkForm } from '../../../shared/ui';
import { CaptureDialog } from '../CaptureDialog';
import { ExportDialog } from '../ExportDialog';
import { JobsDrawer } from '../JobsDrawer';
import { SnapshotHistoryDialog } from '../SnapshotHistoryDialog';
import { SaveStyleKitDialog } from '../templates/SaveStyleKitDialog';
import type { ToolbarPanel } from './ToolbarUtilityActions';

/** 顶栏触发的录屏条、录屏选择及全局弹窗集合。 */
export function ToolbarDialogs({
  snapshot,
  view,
  send,
  session,
  tick,
  showCapture,
  panel,
  close,
}: {
  snapshot: ToolbarSnapshot;
  view: WorkView;
  send: Send;
  session: EditorSession;
  tick: number;
  showCapture: boolean;
  panel: ToolbarPanel;
  close: () => void;
}) {
  const { position, update } = session;
  const base = view.status === 'base';
  const recording = snapshot.capture.status !== 'idle' ? snapshot.capture : undefined;
  const captureTick = snapshot.captureInsertAtTick ?? tick;
  const options = {
    autoCursor: position.autoCursor ?? true,
    autoZoom: position.autoZoom ?? false,
  };

  // 同一时刻只能有一个模态层接管背景 inert 和键盘焦点。
  if (showCapture && !recording && base)
    return <CaptureDialog options={options} update={update} send={send} close={close} />;

  return (
    <>
      {recording && <RecordingBar capture={recording} send={send} tick={captureTick} view={view} />}
      {panel === 'create' && (
        <CreateWorkForm
          guides={snapshot.creativeGuides}
          send={send}
          done={close}
          projectsDirectory={snapshot.projectsDirectory}
        />
      )}
      {panel === 'save_style_kit' && base && (
        <SaveStyleKitDialog view={view} send={send} close={close} />
      )}
      {panel === 'export' && (
        <ExportDialog
          close={close}
          view={view}
          jobs={snapshot.jobs}
          defaultNormalizeLoudness={snapshot.normalizeLoudness}
          send={send}
        />
      )}
      {panel === 'jobs' && <JobsDrawer close={close} snapshot={snapshot} send={send} />}
      {panel === 'history' && (
        <SnapshotHistoryDialog close={close} snapshot={snapshot} send={send} />
      )}
    </>
  );
}
