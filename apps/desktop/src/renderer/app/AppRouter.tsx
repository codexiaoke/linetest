import { useEffect, useEffectEvent } from 'react';
import {
  MemoryRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  type MemoryRouterProps,
} from 'react-router';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../shared/model';
import { workKey, type EditorSession } from '../shared/state';
import { ROUTES, defaultPath } from './routes';
import { WorkbenchPage } from '../pages/workbench';
import { WelcomePage } from '../pages/welcome';
import { SettingsPage } from '../pages/settings';

declare global {
  interface Window {
    /** 预加载层转发的固定原生菜单动作。 */
    subscribeLinetestDesktopAction?: (
      listener: (action: 'open_settings' | 'start_capture') => void,
    ) => () => void;
  }
}

interface Props {
  snapshot: WorkbenchSnapshot;
  send: Send;
  report: (e: unknown) => void;
  session: EditorSession;
}
/** 只守卫依赖作品状态的页面。设置页持续订阅快照，返回时选择此刻可用的入口。 */
function DesktopRoutes({ snapshot, send, report, session }: Props) {
  const navigate = useNavigate();
  const { search } = useLocation();
  const view = snapshot.view;
  const home = defaultPath(view);
  const openSettings = () => void navigate(ROUTES.settings);
  const capturePath = ROUTES.workbench + '?capture=1';
  const onDesktopAction = useEffectEvent((action: 'open_settings' | 'start_capture') => {
    if (action === 'open_settings') void navigate(ROUTES.settings + '/general');
    else if (view.status === 'base' && snapshot.capture.status === 'idle')
      void navigate(capturePath);
  });
  useEffect(() => window.subscribeLinetestDesktopAction?.((action) => onDesktopAction(action)), []);
  return (
    <Routes>
      <Route
        path={ROUTES.welcome}
        element={
          view.status === 'empty' ? (
            <WelcomePage snapshot={snapshot} send={send} openSettings={openSettings} />
          ) : (
            <Navigate to={home} replace />
          )
        }
      />
      <Route
        path={ROUTES.workbench}
        element={
          view.status !== 'empty' ? (
            <WorkbenchPage
              key={workKey(view)}
              snapshot={snapshot}
              view={view}
              send={send}
              report={report}
              session={session}
              openSettings={openSettings}
              captureOpen={search === '?capture=1'}
              onCaptureOpenChange={(open) =>
                void navigate(open ? capturePath : ROUTES.workbench, { replace: true })
              }
            />
          ) : (
            <Navigate to={home} replace />
          )
        }
      />
      <Route
        path={ROUTES.settings}
        element={<Navigate to={ROUTES.settings + '/appearance'} replace />}
      />
      <Route
        path={ROUTES.settingsTab}
        element={
          <SettingsPage
            snapshot={snapshot}
            send={send}
            onBack={() => void navigate(home, { replace: true })}
          />
        }
      />
      <Route path="*" element={<Navigate to={home} replace />} />
    </Routes>
  );
}
/** 内存导航不触碰主帧 URL，宿主 IPC 的来源鉴权始终使用原始入口。 */
export function AppRouter({
  initialEntries,
  ...props
}: Props & { initialEntries?: MemoryRouterProps['initialEntries'] }) {
  return (
    <MemoryRouter initialEntries={initialEntries ?? [defaultPath(props.snapshot.view)]}>
      <DesktopRoutes {...props} />
    </MemoryRouter>
  );
}
