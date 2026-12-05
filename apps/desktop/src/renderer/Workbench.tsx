import { useCallback, useRef, useState } from 'react';
import { FolderOpenIcon } from '@hugeicons/core-free-icons';
import type {
  CanvasSelectionContext,
  DesktopBridgeApi,
  WorkbenchSnapshot,
} from '@linetest/contracts';
import { AgentPanel } from './AgentPanel';
import { ErrorContext, ErrorNotice, Brand, CreateForm, Icon, ThemeSelect } from './Controls';
import { Preview } from './Preview';
import { ResourcePanel } from './ResourcePanel';
import { Timeline } from './Timeline';
import { Toolbar } from './Toolbar';
import { frameImage } from './scene-preview';
import { useTransport } from './useTransport';
import { useWorkSnapshot } from './useWorkSnapshot';
import { frameTick, viewport, type Send, type WorkView } from './workbench-model';
import s from './Workbench.module.css';

interface Props {
  snapshot: WorkbenchSnapshot;
  send: Send;
  report: (e: unknown) => void;
}
function Editor({ snapshot, view, send, report }: Props & { view: WorkView }) {
  const [selected, setSelected] = useState<string>(),
    [selection, setSelection] = useState<CanvasSelectionContext>();
  const [prompter, setPrompter] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const capture = useRef(0);
  const transport = useTransport(view);
  const clip = view.work.tracks.flatMap((t) => t.clips).find((c) => c.id === selected);
  const clearSelection = useCallback(() => {
    capture.current++;
    setSelection(undefined);
    setCapturing(false);
  }, []);
  function select(id: string, frame?: number) {
    clearSelection();
    setSelected(id);
    if (frame !== undefined) transport.seek(frame);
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
  const tick = frameTick(transport.frame, view.work.fps);
  return (
    <div className={s.editor}>
      <Toolbar
        snapshot={snapshot}
        view={view}
        send={send}
        prompter={prompter}
        togglePrompter={() => setPrompter(!prompter)}
      />
      <ResourcePanel view={view} clip={clip} tick={tick} select={select} send={send} />
      <Preview
        view={view}
        clip={clip}
        transport={transport}
        send={send}
        report={report}
        pick={select}
        attach={(ctx, svg) => void attach(ctx, svg).catch(report)}
        prompter={prompter}
        closePrompter={() => setPrompter(false)}
      />
      <Timeline
        view={view}
        tick={tick}
        clip={clip}
        seek={transport.seek}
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
        frame={transport.frame}
      />
    </div>
  );
}
/** 单一快照驱动空态、正式编辑与修改卡投影；切换作品时清除旧作品的播放头和输入草稿。 */
export function Workbench({ snapshot, send, report }: Props) {
  const view = snapshot.view;
  if (view.status !== 'empty')
    return (
      <Editor
        key={JSON.stringify([view.workDirectory, view.work.metadata.id])}
        view={view}
        snapshot={snapshot}
        send={send}
        report={report}
      />
    );
  return (
    <div className={s.welcome}>
      <header>
        <Brand />
        <ThemeSelect theme={snapshot.uiTheme} send={send} />
      </header>
      <section className={s.welcomeBody}>
        <div className={s.openWork}>
          <div className={s.filmMark} aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
          <h1>作品工作台</h1>
          <p>打开一个作品，从上次的镜头继续。</p>
          <button onClick={() => void send({ type: 'open_work' })}>
            <Icon icon={FolderOpenIcon} />
            打开已有作品目录
          </button>
        </div>
        <div className={s.createWork}>
          <h2>新建作品</h2>
          <CreateForm send={send} />
        </div>
      </section>
      <AgentPanel
        snapshot={snapshot}
        send={send}
        clip={undefined}
        selection={undefined}
        clearSelection={() => {}}
        frame={0}
      />
    </div>
  );
}
/** React 管理工作台根节点的实际主题；场景 iframe 仅接收 scene-runtime 的独立文档。 */
export function WorkbenchRoot({
  snapshot,
  children,
}: {
  snapshot: WorkbenchSnapshot | undefined;
  children: React.ReactNode;
}) {
  return (
    <main id="workbench" className={s.workbench} data-theme={snapshot?.uiTheme ?? 'dark'}>
      {children}
    </main>
  );
}
/** 固定预加载桥的 React 入口，所有请求的异常收敛到可关闭的错误条。 */
export function DesktopApp({ bridge }: { bridge: DesktopBridgeApi }) {
  const { snapshot, send, error, setError, report } = useWorkSnapshot(bridge);
  return (
    <ErrorContext.Provider value={{ message: error, dismiss: () => setError('') }}>
      <WorkbenchRoot snapshot={snapshot}>
        {snapshot ? (
          <Workbench snapshot={snapshot} send={send} report={report} />
        ) : (
          <div className={s.loading}>
            {error ? '无法读取工作台' : '正在读取工作台…'}{' '}
            <button onClick={() => window.location.reload()}>重新载入</button>
          </div>
        )}
        <ErrorNotice />
      </WorkbenchRoot>
    </ErrorContext.Provider>
  );
}
