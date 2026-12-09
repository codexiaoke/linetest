import {
  Button,
  CreateWorkForm,
  Dialog,
  DropdownMenu,
  Icon,
  SegmentedControl,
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
  ArrowDown01Icon,
  Tick02Icon,
  Home01Icon,
  Settings02Icon,
  Time03Icon,
  Task01Icon,
  TextAlignLeftIcon,
  Film01Icon,
} from '@hugeicons/core-free-icons';
import {
  WORK_VISUAL_THEME_PRESETS,
  type AspectRatio,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import { command, type Send, type WorkView } from '../../shared/model';
import type { EditorSession } from '../../shared/state';
import { CourseSwitcherTrigger } from '../../features/course';
import s from './TopToolbar.module.css';
import popup from '../../shared/ui/Popup.module.css';
import { usePopup } from '../../shared/ui/usePopup';
import { CaptureDialog } from './CaptureDialog';
import { RecordingBar } from '../../features/capture';
import { JobsDrawer } from './JobsDrawer';
import { ExportDialog } from './ExportDialog';
import { SnapshotHistoryDialog } from './SnapshotHistoryDialog';

function VisualThemePicker({ view, send }: { view: WorkView; send: Send }) {
  const { open, setOpen, trigger, panel } = usePopup();
  const editable = view.status === 'base';
  const selected = view.work.visualTheme.presetId;
  const hint = editable ? '仅改变视频成片画面，不影响软件深浅外观' : '退出试看后可切换成片风格';
  return (
    <>
      <Button
        ref={trigger}
        size="xs"
        disabled={!editable}
        title={hint}
        aria-expanded={editable && open}
        onClick={() => setOpen(!open)}
      >
        成片风格 <Icon icon={ArrowDown01Icon} size={12} />
      </Button>
      {editable && open && (
        <div
          ref={panel}
          className={popup.popup + ' ' + s.themePicker}
          popover="manual"
          role="group"
          aria-label="成片风格"
        >
          <p>{hint}</p>
          {WORK_VISUAL_THEME_PRESETS.map(({ id, label, description, theme }) => (
            <Button
              aria-label={label}
              key={id}
              className={popup.item}
              aria-pressed={id === selected}
              onClick={() => {
                setOpen(false);
                trigger.current?.focus();
                const subtitleStyle = view.work.visualTheme.subtitleStyle;
                void send(
                  command({
                    type: 'set_visual_theme',
                    visualTheme: subtitleStyle ? { ...theme, subtitleStyle } : theme,
                  }),
                );
              }}
            >
              <span className={s.swatches} aria-hidden="true">
                {[theme.background, theme.foreground, theme.accent].map((color) => (
                  <i key={color} style={{ backgroundColor: color }} />
                ))}
              </span>
              <span className={s.presetCopy}>
                <strong>{label}</strong>
                <small>{description}</small>
              </span>
              {id === selected && <Icon icon={Tick02Icon} size={14} />}
            </Button>
          ))}
          <div className={s.subtitleStyleRow}>
            <span>字幕样式</span>
            <SegmentedControl
              label="成片字幕样式"
              value={view.work.visualTheme.subtitleStyle ?? 'bar'}
              onChange={(subtitleStyle) =>
                void send(
                  command({
                    type: 'set_visual_theme',
                    visualTheme: { ...view.work.visualTheme, subtitleStyle },
                  }),
                )
              }
              options={[
                { value: 'bar', label: '经典底条' },
                { value: 'pill', label: '圆角胶囊' },
                { value: 'cinema', label: '影院高亮' },
              ]}
            />
          </div>
        </div>
      )}
    </>
  );
}

/** 全局操作只提交宿主请求；历史与任务列表始终取自当前快照。 */
export function TopToolbar({
  snapshot,
  view,
  send,
  session: { position, update },
  openSettings,
  frame = 0,
  tick,
  captureOpen,
  onCaptureOpenChange,
}: {
  frame?: number;
  tick: number;
  snapshot: WorkbenchSnapshot;
  view: WorkView;
  send: Send;
  session: EditorSession;
  openSettings: () => void;
  captureOpen?: boolean;
  onCaptureOpenChange?: (open: boolean) => void;
}) {
  const [panel, setPanel] = useState<'create' | 'history' | 'jobs' | 'export' | null>(null);
  const showCapture = Boolean(captureOpen);
  const base = view.status === 'base';
  const options = { autoCursor: position.autoCursor ?? true, autoZoom: position.autoZoom ?? false };
  const recording = snapshot.capture.status !== 'idle' ? snapshot.capture : undefined;
  const captureTick = snapshot.captureInsertAtTick ?? tick;
  const recordingLabel = snapshot.capture.status === 'countdown' ? '开录倒计时' : '录制中';
  const runningExport = snapshot.jobs.find(
    (job) => job.kind === 'export' && job.state.status === 'running',
  );
  const queuedExportCount = snapshot.jobs.filter(
    (job) => job.kind === 'export' && job.state.status === 'queued',
  ).length;
  const hasActiveExport = Boolean(runningExport) || queuedExportCount > 0;
  const exportButtonLabel =
    runningExport?.state.status === 'running'
      ? `导出中 ${Math.round(runningExport.state.progress * 100)}%`
      : queuedExportCount > 0
        ? '排队导出中'
        : '导出 MP4';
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
      <div className={s.topline}>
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
            aria-expanded={!position.resourcesCollapsed}
            aria-controls="resource-drawer"
            onClick={() => update({ resourcesCollapsed: !position.resourcesCollapsed })}
          >
            <Icon icon={PanelLeftIcon} />
          </Button>
          <span className={s.divider} aria-hidden="true" />
          <div className={s.history} role="group" aria-label="编辑历史">
            <Button
              iconOnly
              title="撤销 (⌘Z)"
              aria-label="撤销"
              disabled={!base || !snapshot.undoCount}
              onClick={() => void send({ type: 'undo' })}
            >
              <Icon icon={Undo02Icon} />
            </Button>
            <Button
              iconOnly
              title="重做 (⇧⌘Z)"
              aria-label="重做"
              disabled={!base || !snapshot.redoCount}
              onClick={() => void send({ type: 'redo' })}
            >
              <Icon icon={Redo02Icon} />
            </Button>
          </div>
        </div>
        <div className={s.center}>
          {snapshot.course ? (
            <CourseSwitcherTrigger
              key={snapshot.course.courseDirectory}
              course={snapshot.course}
              currentTitle={view.work.metadata.title}
              send={send}
              previewing={!base}
            />
          ) : (
            <strong className={s.project} title={view.workDirectory}>
              {view.work.metadata.title}
            </strong>
          )}
          <SegmentedControl<AspectRatio>
            label="成片画幅"
            value={view.work.aspectRatio}
            disabled={!base}
            options={[
              { value: '16:9', label: '16:9' },
              { value: '9:16', label: '9:16' },
            ]}
            onChange={(aspectRatio) =>
              void send(command({ type: 'set_aspect_ratio', aspectRatio }))
            }
          />
          <VisualThemePicker key={view.status} view={view} send={send} />
        </div>
        <div className={s.right}>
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
                      run: () => void send({ type: 'import_asset', insertAtTick: tick }),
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
              { label: '新建作品', icon: PlusSignIcon, run: () => setPanel('create') },
              {
                label: '历史快照',
                icon: Time03Icon,
                groupStart: true,
                run: () => setPanel('history'),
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
                run: () => setPanel('jobs'),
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
            variant="primary"
            disabled={!base && !hasActiveExport}
            title={hasActiveExport ? '查看当前作品导出进度' : '导出当前作品为 MP4'}
            onClick={() => setPanel('export')}
          >
            {exportButtonLabel}
            <Icon icon={ArrowUpRight01Icon} size={13} />
          </Button>
        </div>
      </div>
      {recording && <RecordingBar capture={recording} send={send} tick={captureTick} view={view} />}
      {showCapture && !recording && base && (
        <CaptureDialog options={options} update={update} send={send} tick={tick} close={close} />
      )}
      {view.status === 'preview' && (
        <div className={s.previewBanner}>
          <strong>正在试看修改卡</strong>
          {(
            [
              ['end_preview', '退出试看'],
              ['accept', '接受修改'],
              ['reject', '拒绝修改'],
            ] as const
          ).map(([action, label]) => (
            <Button
              size="xs"
              key={action}
              onClick={() => void send({ type: 'review_card', action, cardId: view.cardId })}
            >
              {label}
            </Button>
          ))}
        </div>
      )}
      {panel === 'create' && (
        <Dialog close={close} title="新建作品">
          <CreateWorkForm send={send} done={close} />
        </Dialog>
      )}
      {panel === 'export' && (
        <ExportDialog close={close} view={view} jobs={snapshot.jobs} send={send} />
      )}
      {panel === 'jobs' && <JobsDrawer close={close} snapshot={snapshot} send={send} />}
      {panel === 'history' && (
        <SnapshotHistoryDialog close={close} snapshot={snapshot} send={send} />
      )}
    </header>
  );
}
