import {
  MemoryRouter,
  Navigate,
  Route,
  Routes,
  useNavigate,
  type MemoryRouterProps,
} from 'react-router';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../shared/model/workbench-view';
import { workKey, type EditorSession } from '../shared/state/editor-session';
import { ROUTES, defaultPath } from './routes';
import { WorkbenchPage } from '../pages/workbench';
import { WelcomePage } from '../pages/welcome';
import { SettingsPage } from '../pages/settings';

interface Props {
  snapshot: WorkbenchSnapshot;
  send: Send;
  report: (e: unknown) => void;
  session: EditorSession;
}
/** 只守卫依赖作品状态的页面。设置页持续订阅快照，返回时选择此刻可用的入口。 */
function DesktopRoutes({ snapshot, send, report, session }: Props) {
  const navigate = useNavigate();
  const view = snapshot.view;
  const home = defaultPath(view);
  const openSettings = () => void navigate(ROUTES.settings);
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
