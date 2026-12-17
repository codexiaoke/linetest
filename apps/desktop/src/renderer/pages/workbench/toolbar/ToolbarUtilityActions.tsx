import { memo } from 'react';
import {
  ArrowUpRight01Icon,
  Film01Icon,
  FolderOpenIcon,
  Image01Icon,
  PanelRightIcon,
  PlusSignIcon,
  RecordIcon,
  RefreshIcon,
  Settings02Icon,
  Task01Icon,
  TextAlignLeftIcon,
  Time03Icon,
} from '@hugeicons/core-free-icons';
import type { ToolbarSnapshot } from './useToolbarSnapshot';
import type { Send, WorkView } from '../../../shared/model';
import type { EditorSession } from '../../../shared/state';
import { Button, DropdownMenu, Icon } from '../../../shared/ui';
import s from '../TopToolbar.module.css';

export type ToolbarPanel = 'create' | 'history' | 'jobs' | 'export' | 'save_blueprint' | null;

type MenuItem = {
  label: string;
  icon: typeof FolderOpenIcon;
  run: () => void;
  detail?: string;
  checked?: boolean;
  groupStart?: boolean;
};

function buildCoverMenuItems(
  workDirectory: string | undefined,
  hasCustomCover: boolean,
  send: Send,
): MenuItem[] {
  if (!workDirectory) return [];
  const items: MenuItem[] = [
    {
      label: hasCustomCover ? '更换自定义封面…' : '自定义封面…',
      icon: Image01Icon,
      run: () =>
        void send({
          type: 'set_project_cover',
          kind: 'work',
          directory: workDirectory,
        }),
    },
  ];
  if (hasCustomCover) {
    items.push({
      label: '恢复默认首帧封面',
      icon: RefreshIcon,
      run: () =>
        void send({
          type: 'clear_project_cover',
          kind: 'work',
          directory: workDirectory,
        }),
    });
  }
  return items;
}

function buildMoreMenuItems({
  snapshot,
  view,
  send,
  session,
  frame,
  onOpenPanel,
}: {
  snapshot: ToolbarSnapshot;
  view: WorkView;
  send: Send;
  session: EditorSession;
  frame: number;
  onOpenPanel: (panel: Exclude<ToolbarPanel, null>) => void;
}): MenuItem[] {
  const { position, update } = session;
  const baseItems: MenuItem[] =
    view.status === 'base'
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
          ...buildCoverMenuItems(
            view.workDirectory,
            Boolean(snapshot.currentWorkHasCustomCover),
            send,
          ),
        ]
      : [];

  if (
    view.status === 'base' &&
    view.work.tracks.some((t) => t.kind === 'main' && t.clips.length > 0)
  ) {
    baseItems.push({
      label: '存为我的成片模板…',
      icon: Film01Icon,
      run: () => onOpenPanel('save_blueprint'),
    });
  }

  return [
    {
      label: '打开作品',
      icon: FolderOpenIcon,
      run: () => void send({ type: 'open_work' }),
    },
    ...baseItems,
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
  ];
}

function exportButtonMeta(snapshot: ToolbarSnapshot, base: boolean, frameCount: number) {
  const runningExport = snapshot.jobs.find(
    (job) => job.kind === 'export' && job.state.status === 'running',
  );
  const queuedExportCount = snapshot.jobs.filter(
    (job) => job.kind === 'export' && job.state.status === 'queued',
  ).length;
  const hasActiveExport = Boolean(runningExport) || queuedExportCount > 0;
  const disabled = (!base || frameCount === 0) && !hasActiveExport;
  const label =
    runningExport?.state.status === 'running'
      ? `导出中 ${Math.round(runningExport.state.progress * 100)}%`
      : queuedExportCount > 0
        ? '排队导出中'
        : '导出 MP4';
  const title = hasActiveExport
    ? '查看当前作品导出进度'
    : frameCount === 0
      ? '先让 AI 导演生成画面后再导出'
      : '导出当前作品为 MP4';
  return { disabled, label, title };
}

/** 顶栏右侧全局工具组（更多 / 设置 / 智能体侧栏开关 / 导出）；可在独立顶栏或融合后的 AI 导演顶栏复用。 */
export const ToolbarUtilityActions = memo(function ToolbarUtilityActions({
  snapshot,
  view,
  send,
  session,
  openSettings,
  frame = 0,
  frameCount = 0,
  onOpenPanel,
}: {
  snapshot: ToolbarSnapshot;
  view: WorkView;
  send: Send;
  session: EditorSession;
  openSettings: () => void;
  frame?: number;
  frameCount?: number;
  onOpenPanel: (panel: Exclude<ToolbarPanel, null>) => void;
}) {
  const { position, update } = session;
  const recording = snapshot.capture.status !== 'idle';
  const recordingLabel = snapshot.capture.status === 'countdown' ? '开录倒计时' : '录制中';
  const exportMeta = exportButtonMeta(snapshot, view.status === 'base', frameCount);
  const menuItems = buildMoreMenuItems({ snapshot, view, send, session, frame, onOpenPanel });

  return (
    <div className={s.utilityActions}>
      <DropdownMenu label="更多" items={menuItems} />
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
        variant={exportMeta.disabled ? 'subtle' : 'primary'}
        disabled={exportMeta.disabled}
        title={exportMeta.title}
        onClick={() => onOpenPanel('export')}
      >
        {exportMeta.label}
        <Icon icon={ArrowUpRight01Icon} size={12} />
      </Button>
    </div>
  );
});
