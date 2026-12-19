import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { Home01Icon, PanelLeftIcon, Redo02Icon, Undo02Icon } from '@hugeicons/core-free-icons';
import type { ToolbarSnapshot } from './toolbar/useToolbarSnapshot';
import { CourseSwitcherTrigger } from '../../features/course';
import { frameTick, timecode, type Send, type WorkView } from '../../shared/model';
import type { EditorSession } from '../../shared/state';
import { Button, Icon, isShortcutReserved, WorkGuidePicker } from '../../shared/ui';
import { BackgroundWorksPill } from './toolbar/BackgroundWorksPill';
import { PreviewBanner } from './toolbar/PreviewBanner';
import { ToolbarDialogs } from './toolbar/ToolbarDialogs';
import { ToolbarUtilityActions, type ToolbarPanel } from './toolbar/ToolbarUtilityActions';
import s from './TopToolbar.module.css';

export { ToolbarUtilityActions, type ToolbarPanel };

/** 独立顶栏与融合顶栏共用面板状态和焦点归还目标。 */
export function useToolbarPanel(captureOpen: boolean, editorRef: RefObject<HTMLDivElement | null>) {
  const [toolbarPanel, setToolbarPanel] = useState<ToolbarPanel>(null);
  // 托盘和素材栏共用录屏路由。提交本次渲染前清掉旧面板，退出录屏时不能再弹回。
  if (captureOpen && toolbarPanel !== null) setToolbarPanel(null);

  const panelTrigger = useRef<Element | null>(null);
  const wasCapturing = useRef(captureOpen);
  const changePanel = useCallback((next: ToolbarPanel) => {
    if (next) panelTrigger.current = document.activeElement;
    setToolbarPanel(next);
  }, []);
  useLayoutEffect(() => {
    // 新建表单自动聚焦、课程入口重挂都会让 Dialog 记住的节点失效，仅在焦点丢失时补回。
    if (wasCapturing.current && !captureOpen && document.activeElement === document.body) {
      const trigger =
        panelTrigger.current ??
        editorRef.current?.querySelector('button[aria-label="切换课节与课程管理"]');
      if (trigger instanceof HTMLElement) trigger.focus();
    }
    wasCapturing.current = captureOpen;
    if (!captureOpen && !toolbarPanel) panelTrigger.current = null;
  }, [captureOpen, toolbarPanel, editorRef]);

  return { toolbarPanel, changePanel };
}

function useUndoRedoShortcut(base: boolean, undoCount: number, redoCount: number, send: Send) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        !(e.metaKey || e.ctrlKey) ||
        e.altKey ||
        e.key.toLowerCase() !== 'z' ||
        isShortcutReserved(e)
      ) {
        return;
      }
      if (base && (e.shiftKey ? redoCount : undoCount)) {
        e.preventDefault();
        void send({ type: e.shiftKey ? 'redo' : 'undo' });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [send, base, undoCount, redoCount]);
}

function ToolbarTitleCluster({
  snapshot,
  view,
  send,
  base,
  frameCount,
}: {
  snapshot: ToolbarSnapshot;
  view: WorkView;
  send: Send;
  base: boolean;
  frameCount: number;
}) {
  const durationLabel =
    frameCount > 0 ? timecode(frameTick(frameCount, view.work.fps)).slice(0, 5) : undefined;
  return (
    <div className={s.titleCluster}>
      {snapshot.course ? (
        <CourseSwitcherTrigger
          key={snapshot.course.courseDirectory}
          course={snapshot.course}
          backgroundWorks={snapshot.backgroundWorks ?? []}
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
            {durationLabel ? `${view.work.aspectRatio} · ${durationLabel}` : view.work.aspectRatio}
          </span>
        </>
      )}
      <WorkGuidePicker view={view} guides={snapshot.creativeGuides} send={send} />
    </div>
  );
}

/** 全局操作只提交宿主请求；历史与任务列表始终取自当前快照。 */
export const TopToolbar = memo(function TopToolbar({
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
  snapshot: ToolbarSnapshot;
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
  const base = view.status === 'base';
  const resourcesCollapsed = position.resourcesCollapsed ?? true;

  useUndoRedoShortcut(base, snapshot.undoCount, snapshot.redoCount, send);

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
          {/* 课程弹窗由课程入口自管，只重置这部分，保留其余顶栏按钮供 Dialog 恢复焦点。 */}
          <ToolbarTitleCluster
            key={String(captureOpen)}
            snapshot={snapshot}
            view={view}
            send={send}
            base={base}
            frameCount={frameCount}
          />
        </div>
        <div className={s.right}>
          {!!snapshot.backgroundWorks?.length && (
            <BackgroundWorksPill works={snapshot.backgroundWorks} send={send} />
          )}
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
      <PreviewBanner snapshot={snapshot} view={view} send={send} />
      <ToolbarDialogs
        snapshot={snapshot}
        view={view}
        send={send}
        session={session}
        tick={tick}
        showCapture={Boolean(captureOpen)}
        panel={panel}
        close={close}
      />
    </header>
  );
});
