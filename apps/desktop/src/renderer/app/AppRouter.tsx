import { Activity, useCallback, useEffect, useEffectEvent, useState } from 'react';
import {
  MemoryRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useMatch,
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

const ROUTE_STORAGE_KEY = 'linetest:last-route';

/** 读取同窗口刷新前停留的合法路由；不改写主帧 URL，以维持宿主 IPC 来源校验。 */
function readPersistedRoute(view: WorkbenchSnapshot['view']): string | undefined {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return undefined;
    const saved = window.sessionStorage.getItem(ROUTE_STORAGE_KEY);
    if (!saved || !saved.startsWith('/')) return undefined;
    if (saved === ROUTES.settings || saved.startsWith(ROUTES.settings + '/')) return saved;
    if (saved === ROUTES.workbench || saved.startsWith(ROUTES.workbench + '?')) {
      return view.status !== 'empty' ? saved : undefined;
    }
    if (saved === ROUTES.welcome) return view.status === 'empty' ? saved : undefined;
    return undefined;
  } catch {
    return undefined;
  }
}

function savePersistedRoute(path: string): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    window.sessionStorage.setItem(ROUTE_STORAGE_KEY, path);
  } catch {
    // 隐私模式或存储受限时忽略，回退为默认首页。
  }
}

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
  const { pathname, search } = useLocation();
  const view = snapshot.view;
  const home = defaultPath(view);
  const active = Boolean(useMatch(ROUTES.workbench));
  const key = workKey(view);
  // 只保留已经显示过的当前作品。直接恢复设置页或切换作品时，不在后台挂载另一份时间轴。
  const [visited, setVisited] = useState(active ? key : '');
  if (visited !== key && (active || visited)) setVisited(active ? key : '');
  // 返回入口由当前作品决定，工作台不会按历史索引后退。各入口替换当前项，防止内存路由永久保留每次往返。
  const openSettings = useCallback(
    () => void navigate(ROUTES.settings + '/general', { replace: true }),
    [navigate],
  );
  const capturePath = ROUTES.workbench + '?capture=1';
  const openRecognitionSettings = useCallback(
    () => void navigate(ROUTES.settings + '/recognition', { replace: true }),
    [navigate],
  );
  const changeCapture = useCallback(
    (open: boolean) => void navigate(open ? capturePath : ROUTES.workbench, { replace: true }),
    [navigate, capturePath],
  );
  const onDesktopAction = useEffectEvent((action: 'open_settings' | 'start_capture') => {
    if (action === 'open_settings') openSettings();
    else if (view.status === 'base' && snapshot.capture.status === 'idle') changeCapture(true);
  });
  useEffect(() => window.subscribeLinetestDesktopAction?.((action) => onDesktopAction(action)), []);
  useEffect(() => {
    savePersistedRoute(pathname + search);
  }, [pathname, search]);
  return (
    <>
      {view.status !== 'empty' && (active || visited === key) && (
        <Activity key={key} mode={active ? 'visible' : 'hidden'}>
          <WorkbenchPage
            inSettings={!active}
            snapshot={snapshot}
            view={view}
            send={send}
            report={report}
            session={session}
            openSettings={openSettings}
            openRecognitionSettings={openRecognitionSettings}
            captureOpen={search === '?capture=1'}
            onCaptureOpenChange={changeCapture}
          />
        </Activity>
      )}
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
          element={view.status === 'empty' ? <Navigate to={home} replace /> : null}
        />
        <Route
          path={ROUTES.settings}
          element={<Navigate to={ROUTES.settings + '/general'} replace />}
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
    </>
  );
}
/** 内存导航不触碰主帧 URL，宿主 IPC 的来源鉴权始终使用原始入口；通过 sessionStorage 保持刷新不丢页。 */
export function AppRouter({
  initialEntries,
  ...props
}: Props & { initialEntries?: MemoryRouterProps['initialEntries'] }) {
  const initial = initialEntries ?? [
    readPersistedRoute(props.snapshot.view) ?? defaultPath(props.snapshot.view),
  ];
  return (
    <MemoryRouter initialEntries={initial}>
      <DesktopRoutes {...props} />
    </MemoryRouter>
  );
}
