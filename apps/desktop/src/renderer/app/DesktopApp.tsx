import type { WorkbenchSnapshot, DesktopBridgeApi } from '@linetest/contracts';
import { ErrorBanner, ErrorContext } from '../shared/ui';
import { useWorkSnapshot } from '../shared/state/useWorkSnapshot';
import { useEditorSession, workKey } from '../shared/state/editor-session';
import { AppRouter } from './AppRouter';
import ui from '../shared/styles/primitives.module.css';
import s from './DesktopApp.module.css';
/** React 管理工作台根节点的实际主题；场景 iframe 仅接收 scene-runtime 的独立文档。 */
export function WorkbenchRoot({
  snapshot,
  children,
}: {
  snapshot: WorkbenchSnapshot | undefined;
  children: React.ReactNode;
}) {
  return (
    <main id="workbench" className={ui.workbench} data-theme={snapshot?.uiTheme ?? 'dark'}>
      {children}
    </main>
  );
}
/** 固定预加载桥的 React 入口，所有请求的异常收敛到可关闭的错误条。 */
export function DesktopApp({ bridge }: { bridge: DesktopBridgeApi }) {
  const { snapshot, send, error, setError, report } = useWorkSnapshot(bridge);
  const session = useEditorSession(workKey(snapshot?.view));
  return (
    <ErrorContext.Provider value={{ message: error, dismiss: () => setError('') }}>
      <WorkbenchRoot snapshot={snapshot}>
        {snapshot ? (
          <AppRouter session={session} snapshot={snapshot} send={send} report={report} />
        ) : (
          <div className={s.loading}>
            {error ? '无法读取工作台' : '正在读取工作台…'}{' '}
            <button onClick={() => window.location.reload()}>重新载入</button>
          </div>
        )}
        <ErrorBanner />
      </WorkbenchRoot>
    </ErrorContext.Provider>
  );
}
