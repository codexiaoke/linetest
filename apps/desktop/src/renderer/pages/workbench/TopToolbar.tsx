import {
  Button,
  CreateWorkForm,
  Dialog,
  DropdownMenu,
  Icon,
  isShortcutReserved,
} from '../../shared/ui';
import { useEffect, useState } from 'react';
import {
  FolderOpenIcon,
  Image01Icon,
  PlusSignIcon,
  PanelLeftIcon,
  PanelRightIcon,
  RefreshIcon,
  Undo02Icon,
  Redo02Icon,
  RecordIcon,
  ArrowUpRight01Icon,
  Home01Icon,
  Settings02Icon,
  Time03Icon,
  Task01Icon,
  TextAlignLeftIcon,
  Film01Icon,
} from '@hugeicons/core-free-icons';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { frameTick, timecode, type Send, type WorkView } from '../../shared/model';
import type { EditorSession } from '../../shared/state';
import { CourseSwitcherTrigger } from '../../features/course';
import s from './TopToolbar.module.css';
import { CaptureDialog } from './CaptureDialog';
import { RecordingBar } from '../../features/capture';
import { JobsDrawer } from './JobsDrawer';
import { ExportDialog } from './ExportDialog';
import { SnapshotHistoryDialog } from './SnapshotHistoryDialog';

export type ToolbarPanel = 'create' | 'history' | 'jobs' | 'export' | null;

/** 顶栏右侧全局工具组（更多 / 设置 / 智能体侧栏开关 / 导出）；可在独立顶栏或融合后的 AI 导演顶栏复用。 */
export function ToolbarUtilityActions({
  snapshot,
  view,
  send,
  session: { position, update },
  openSettings,
  frame = 0,
  frameCount = 0,
  onOpenPanel,
}: {
  snapshot: WorkbenchSnapshot;
  view: WorkView;
  send: Send;
  session: EditorSession;
  openSettings: () => void;
  frame?: number;
  frameCount?: number;
  onOpenPanel: (panel: Exclude<ToolbarPanel, null>) => void;
}) {
  const base = view.status === 'base';
  const recording = snapshot.capture.status !== 'idle' ? snapshot.capture : undefined;
  const recordingLabel = snapshot.capture.status === 'countdown' ? '开录倒计时' : '录制中';
  const runningExport = snapshot.jobs.find(
    (job) => job.kind === 'export' && job.state.status === 'running',
  );
  const queuedExportCount = snapshot.jobs.filter(
    (job) => job.kind === 'export' && job.state.status === 'queued',
  ).length;
  const hasActiveExport = Boolean(runningExport) || queuedExportCount > 0;
  const exportDisabled = (!base || frameCount === 0) && !hasActiveExport;
  const exportButtonLabel =
    runningExport?.state.status === 'running'
      ? `导出中 ${Math.round(runningExport.state.progress * 100)}%`
      : queuedExportCount > 0
        ? '排队导出中'
        : '导出 MP4';

  return (
    <div className={s.utilityActions}>
      <DropdownMenu
        label="更多"
        items={[
          {
            label: '打开作品',
            icon: FolderOpenIcon,
            run: () => void send({ type: 'open_work' }),
          },
          ...(base
            ? [
                {
                  label: '导入素材…',
                  icon: PlusSignIcon,
                  run: () => void send({ type: 'import_asset' }),
                },
                ...(['srt', 'vtt'] as const).map((format) => ({
                  label: '导出字幕 (.' + format + ')',
                  icon: TextAlignLeftIcon,
                  run: () => void send({ type: 'export_subtitles', format }),
                })),
                {
                  label: '将当前帧设为封面',
                  icon: Film01Icon,
                  groupStart: true,
                  run: () => void send({ type: 'set_work_cover_frame', frameIndex: frame }),
                },
                ...(view.workDirectory
                  ? (() => {
                      const workDir = view.workDirectory;
                      return [
                        {
                          label: snapshot.currentWorkHasCustomCover
                            ? '更换自定义封面…'
                            : '自定义封面…',
                          icon: Image01Icon,
                          run: () =>
                            void send({
                              type: 'set_project_cover',
                              kind: 'work',
                              directory: workDir,
                            }),
                        },
                        ...(snapshot.currentWorkHasCustomCover
                          ? [
                              {
                                label: '恢复默认首帧封面',
                                icon: RefreshIcon,
                                run: () =>
                                  void send({
                                    type: 'clear_project_cover',
                                    kind: 'work',
                                    directory: workDir,
                                  }),
                              },
                            ]
                          : []),
                      ];
                    })()
                  : []),
              ]
            : []),
          { label: '新建作品', icon: PlusSignIcon, run: () => onOpenPanel('create') },
          {
            label: '历史快照',
            icon: Time03Icon,
            groupStart: true,
            run: () => onOpenPanel('history'),
          },
          {
            label: '提词器',
            icon: TextAlignLeftIcon,
            checked: position.prompterOpen,
            detail: position.prompterOpen ? '开' : '关',
            run: () => update({ prompterOpen: !position.prompterOpen }),
          },
          {
            label: '后台任务',
            icon: Task01Icon,
            detail: String(snapshot.jobs.length),
            run: () => onOpenPanel('jobs'),
          },
        ]}
      />
      <Button iconOnly aria-label="设置" title="设置" onClick={openSettings}>
        <Icon icon={Settings02Icon} />
      </Button>
      <Button
        iconOnly
        className={s.panelToggle}
        aria-label="切换智能体侧栏"
        title="切换右侧智能体侧栏"
        aria-expanded={!position.agentCollapsed}
        aria-controls="agent-sidebar"
        onClick={() => update({ agentCollapsed: !position.agentCollapsed })}
      >
        <Icon icon={PanelRightIcon} />
      </Button>
      <span className={s.divider} aria-hidden="true" />
      {recording && (
        <Button
          size="xs"
          variant="danger"
          aria-controls="recording-bar"
          onClick={() => document.getElementById('recording-bar')?.focus()}
        >
          <Icon icon={RecordIcon} size={13} />
          {recordingLabel}
        </Button>
      )}
      <Button
        size="sm"
        className={s.exportBtn}
        variant={exportDisabled ? 'subtle' : 'primary'}
        disabled={exportDisabled}
        title={
          hasActiveExport
            ? '查看当前作品导出进度'
            : frameCount === 0
              ? '先让 AI 导演生成画面后再导出'
              : '导出当前作品为 MP4'
        }
        onClick={() => onOpenPanel('export')}
      >
        {exportButtonLabel}
        <Icon icon={ArrowUpRight01Icon} size={12} />
      </Button>
    </div>
  );
}

/** 全局操作只提交宿主请求；历史与任务列表始终取自当前快照。 */
export function TopToolbar({
  snapshot,
  view,
  send,
  session,
  openSettings,
  frame = 0,
  frameCount = 0,
  tick,
  captureOpen,
  onCaptureOpenChange,
  panel: controlledPanel,
  onPanelChange,
  hideRightActions = false,
  ownsRightEdge = true,
}: {
  frame?: number;
  frameCount?: number;
  tick: number;
  snapshot: WorkbenchSnapshot;
  view: WorkView;
  send: Send;
  session: EditorSession;
  openSettings: () => void;
  captureOpen?: boolean;
  onCaptureOpenChange?: (open: boolean) => void;
  panel?: ToolbarPanel;
  onPanelChange?: (next: ToolbarPanel) => void;
  hideRightActions?: boolean;
  /** 顶栏是否延伸至窗口最右端（融合顶栏模式下由右侧 AI 导演承担右上角窗口按钮留白）。 */
  ownsRightEdge?: boolean;
}) {
  const { position, update } = session;
  const [internalPanel, setInternalPanel] = useState<ToolbarPanel>(null);
  const panel = onPanelChange ? (controlledPanel ?? null) : internalPanel;
  const setPanel = onPanelChange ?? setInternalPanel;
  const showCapture = Boolean(captureOpen);
  const base = view.status === 'base';
  // 方案成员由右侧卡片显示依赖和跳转按钮。顶栏只负责退出方案或成员试看。
  const previewCard =
    view.status === 'preview' && view.cardId
      ? snapshot.session.messages
          .flatMap((m) => m.items)
          .find((i) => i.kind === 'modification' && i.card.cardId === view.cardId)
      : undefined;
  const card = previewCard?.kind === 'modification' ? previewCard.card : undefined;
  const options = { autoCursor: position.autoCursor ?? true, autoZoom: position.autoZoom ?? false };
  const recording = snapshot.capture.status !== 'idle' ? snapshot.capture : undefined;
  const captureTick = snapshot.captureInsertAtTick ?? tick;
  const resourcesCollapsed = position.resourcesCollapsed ?? true;
  const durationLabel =
    frameCount > 0 ? timecode(frameTick(frameCount, view.work.fps)).slice(0, 5) : undefined;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        !(e.metaKey || e.ctrlKey) ||
        e.altKey ||
        e.key.toLowerCase() !== 'z' ||
        isShortcutReserved(e)
      )
        return;
      if (base && (e.shiftKey ? snapshot.redoCount : snapshot.undoCount)) {
        e.preventDefault();
        void send({ type: e.shiftKey ? 'redo' : 'undo' });
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [send, base, snapshot.undoCount, snapshot.redoCount]);
  const close = () => {
    setPanel(null);
    onCaptureOpenChange?.(false);
  };
  return (
    <header className={s.toolbar}>
      <div className={s.topline} data-owns-right-edge={ownsRightEdge || undefined}>
        <div className={s.left}>
          <Button
            iconOnly
            aria-label="首页"
            title="返回首页查看已有作品"
            onClick={() => void send({ type: 'close_work' })}
          >
            <Icon icon={Home01Icon} />
          </Button>
          <Button
            iconOnly
            className={s.panelToggle}
            aria-label="切换资源面板"
            title="切换左侧资源面板"
            aria-expanded={!resourcesCollapsed}
            aria-controls="resource-drawer"
            onClick={() => update({ resourcesCollapsed: !resourcesCollapsed })}
          >
            <Icon icon={PanelLeftIcon} />
          </Button>
          <span className={s.divider} aria-hidden="true" />
          <div className={s.titleCluster}>
            {snapshot.course ? (
              <CourseSwitcherTrigger
                key={snapshot.course.courseDirectory}
                course={snapshot.course}
                currentTitle={view.work.metadata.title}
                send={send}
                previewing={!base}
              />
            ) : (
              <>
                <strong className={s.project} title={view.work.metadata.title}>
                  {view.work.metadata.title}
                </strong>
                <span className={s.aspectBadge}>
                  {durationLabel
                    ? `${view.work.aspectRatio} · ${durationLabel}`
                    : view.work.aspectRatio}
                </span>
              </>
            )}
          </div>
        </div>
        <div className={s.right}>
          <div className={s.history} role="group" aria-label="编辑历史">
            <Button
              iconOnly
              title="撤回上一次接受的修改"
              aria-label="撤销"
              disabled={!base || !snapshot.undoCount}
              onClick={() => void send({ type: 'undo' })}
            >
              <Icon icon={Undo02Icon} />
            </Button>
            <Button
              iconOnly
              title="重做"
              aria-label="重做"
              disabled={!base || !snapshot.redoCount}
              onClick={() => void send({ type: 'redo' })}
            >
              <Icon icon={Redo02Icon} />
            </Button>
          </div>
          {!hideRightActions && (
            <>
              <span className={s.divider} aria-hidden="true" />
              <ToolbarUtilityActions
                snapshot={snapshot}
                view={view}
                send={send}
                session={session}
                openSettings={openSettings}
                frame={frame}
                frameCount={frameCount}
                onOpenPanel={setPanel}
              />
            </>
          )}
        </div>
      </div>
      {recording && <RecordingBar capture={recording} send={send} tick={captureTick} view={view} />}
      {showCapture && !recording && base && (
        <CaptureDialog options={options} update={update} send={send} close={close} />
      )}
      {view.status === 'preview' && (
        <div className={s.previewBanner}>
          <strong>{view.planId ? '正在试看整片方案' : '正在试看修改卡'}</strong>
          {view.planId || card?.plan ? (
            <Button
              size="xs"
              onClick={() => {
                if (view.planId)
                  void send({ type: 'review_plan', planId: view.planId, action: 'end_preview' });
                else if (view.cardId)
                  void send({ type: 'review_card', cardId: view.cardId, action: 'end_preview' });
              }}
            >
              看原片
            </Button>
          ) : (
            (
              [
                ['end_preview', '退出试看'],
                ['accept', '接受修改'],
                ['reject', '拒绝修改'],
              ] as const
            ).map(([action, label]) => (
              <Button
                size="xs"
                key={action}
                onClick={() =>
                  view.cardId &&
                  void send({
                    type: 'review_card',
                    action,
                    cardId: view.cardId,
                    ...(action === 'accept' && { reviewVersion: card?.reviewVersion }),
                  })
                }
              >
                {label}
              </Button>
            ))
          )}
        </div>
      )}
      {panel === 'create' && (
        <Dialog close={close} title="新建作品">
          <CreateWorkForm send={send} done={close} projectsDirectory={snapshot.projectsDirectory} />
        </Dialog>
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
    </header>
  );
}
