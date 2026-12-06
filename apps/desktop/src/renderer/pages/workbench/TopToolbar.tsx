import { useEffect, useState } from 'react';
import {
  FolderOpenIcon,
  PlusSignIcon,
  Undo02Icon,
  Redo02Icon,
  ArrowUpRight01Icon,
} from '@hugeicons/core-free-icons';
import type { AspectRatio, WorkbenchSnapshot } from '@linetest/contracts';
import { command, type Send, type WorkView } from '../../shared/model/workbench-view';
import { BrandLogo, CreateWorkForm, Dialog, Icon, ThemeSwitcher } from '../../shared/ui';
import s from './TopToolbar.module.css';
import ui from '../../shared/styles/primitives.module.css';
import { isShortcutReserved } from '../../shared/ui/keyboard';
import { JobsDrawer } from './JobsDrawer';
import { ExportDialog } from './ExportDialog';
import { SnapshotHistoryDialog } from './SnapshotHistoryDialog';

/** 全局操作只提交宿主请求；历史与任务列表始终取自当前快照。 */
export function TopToolbar({
  snapshot,
  view,
  send,
  prompter,
  togglePrompter,
  openSettings,
}: {
  snapshot: WorkbenchSnapshot;
  view: WorkView;
  send: Send;
  prompter: boolean;
  togglePrompter: () => void;
  openSettings: () => void;
}) {
  const [panel, setPanel] = useState<'create' | 'history' | 'jobs' | 'export' | null>(null);
  const base = view.status === 'base';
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
  const close = () => setPanel(null);
  return (
    <header className={s.toolbar}>
      <div className={s.topline}>
        <BrandLogo />
        <div className={s.project} title={view.workDirectory}>
          <strong>{view.work.metadata.title}</strong>
          <small>{view.workDirectory ?? '作品目录未提供'}</small>
        </div>
        <button title="返回首页查看已有作品" onClick={() => void send({ type: 'close_work' })}>
          首页
        </button>
        <ThemeSwitcher theme={snapshot.uiTheme} send={send} />
        <button onClick={openSettings}>设置</button>
      </div>
      <div className={s.tools}>
        <button title="打开已有作品目录" onClick={() => void send({ type: 'open_work' })}>
          <Icon icon={FolderOpenIcon} />
          打开
        </button>
        <button onClick={() => setPanel('create')}>
          <Icon icon={PlusSignIcon} />
          新建
        </button>
        <button
          title="撤销"
          aria-label="撤销"
          disabled={!base || !snapshot.undoCount}
          onClick={() => void send({ type: 'undo' })}
        >
          <Icon icon={Undo02Icon} />
        </button>
        <button
          title="重做"
          aria-label="重做"
          disabled={!base || !snapshot.redoCount}
          onClick={() => void send({ type: 'redo' })}
        >
          <Icon icon={Redo02Icon} />
        </button>
        <button onClick={() => setPanel('history')}>历史</button>
        <select
          aria-label="成片画幅"
          value={view.work.aspectRatio}
          disabled={!base}
          onChange={(e) =>
            void send(
              command({ type: 'set_aspect_ratio', aspectRatio: e.target.value as AspectRatio }),
            )
          }
        >
          <option value="16:9">16:9 横屏</option>
          <option value="9:16">9:16 竖屏</option>
        </select>
        <button aria-pressed={prompter} onClick={togglePrompter}>
          提词器
        </button>
        <button onClick={() => setPanel('jobs')}>任务 {snapshot.jobs.length}</button>
        <button className={ui.primary} disabled={!base} onClick={() => setPanel('export')}>
          导出 MP4
          <Icon icon={ArrowUpRight01Icon} />
        </button>
      </div>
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
            <button
              key={action}
              onClick={() => void send({ type: 'review_card', action, cardId: view.cardId })}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {panel === 'create' && (
        <Dialog close={close} title="新建作品">
          <CreateWorkForm send={send} done={close} />
        </Dialog>
      )}
      {panel === 'export' && (
        <ExportDialog close={close} view={view} send={send} done={() => setPanel('jobs')} />
      )}
      {panel === 'jobs' && <JobsDrawer close={close} snapshot={snapshot} send={send} />}
      {panel === 'history' && (
        <SnapshotHistoryDialog close={close} snapshot={snapshot} send={send} />
      )}
    </header>
  );
}
