import { useLayoutEffect, useMemo } from 'react';
import { Button, ErrorBanner, ErrorContext } from '../shared/ui';
import type { WorkbenchSnapshot, DesktopBridgeApi } from '@linetest/contracts';

import {
  useWorkSnapshot,
  useEditorSession,
  workKey,
  AssetReaderContext,
  AssetCache,
  AudioPreviewBridge,
  AudioPreviewBridgeContext,
  CaptureBridge,
  CaptureBridgeContext,
  SceneBridge,
  SceneBridgeContext,
} from '../shared/state';
import { CaptureHudPage } from '../pages/capture-hud';
import { AppRouter } from './AppRouter';
import { primitives as ui } from '../shared/styles';
import s from './DesktopApp.module.css';
/** React 管理工作台根节点的实际主题；场景 iframe 仅接收 scene-runtime 的独立文档。 */
export function WorkbenchRoot({
  snapshot,
  children,
  hud = false,
}: {
  snapshot: WorkbenchSnapshot | undefined;
  children: React.ReactNode;
  hud?: boolean;
}) {
  const isMac =
    typeof navigator !== 'undefined' &&
    /Macintosh|MacIntel/i.test(navigator.userAgent + ' ' + navigator.platform);
  return (
    <main
      id="workbench"
      className={hud ? ui.workbench + ' ' + s.hud : ui.workbench}
      data-theme={snapshot?.uiTheme ?? 'dark'}
      data-macos={isMac ? 'true' : undefined}
    >
      {children}
    </main>
  );
}
/** 固定预加载桥的 React 入口，所有请求的异常收敛到可关闭的错误条。 */
export function DesktopApp({ bridge }: { bridge: DesktopBridgeApi }) {
  const { snapshot, send, error, setError, report } = useWorkSnapshot(bridge);
  const hud =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('mode') === 'capture-hud';
  const key = workKey(snapshot?.view);
  const session = useEditorSession(key);
  const assets = snapshot?.view.status !== 'empty' ? snapshot?.view.work.assets : undefined;
  const cache = useMemo(
    () => (key && bridge.readAsset ? new AssetCache(bridge.readAsset) : undefined),
    [bridge, key],
  );
  const capture = useMemo(
    () => (key ? new CaptureBridge(bridge, report) : undefined),
    [key, bridge, report],
  );
  const sceneBridge = useMemo(() => (key ? new SceneBridge(bridge) : undefined), [key, bridge]);
  const audioPreview = useMemo(() => new AudioPreviewBridge(bridge), [bridge]);
  useLayoutEffect(() => cache?.retain(assets ?? []), [cache, assets]);
  return (
    <ErrorContext.Provider value={{ message: error, dismiss: () => setError('') }}>
      <AudioPreviewBridgeContext.Provider value={audioPreview}>
        <CaptureBridgeContext.Provider value={capture}>
          <SceneBridgeContext.Provider value={sceneBridge}>
            <AssetReaderContext.Provider value={cache}>
              <WorkbenchRoot snapshot={snapshot} hud={hud}>
                {hud && snapshot && <CaptureHudPage snapshot={snapshot} send={send} />}
                {!hud &&
                  (snapshot ? (
                    <AppRouter session={session} snapshot={snapshot} send={send} report={report} />
                  ) : (
                    <div className={s.loading}>
                      {error ? '无法读取工作台' : '正在读取工作台…'}{' '}
                      <Button onClick={() => window.location.reload()}>重新载入</Button>
                    </div>
                  ))}
                <ErrorBanner />
              </WorkbenchRoot>
            </AssetReaderContext.Provider>
          </SceneBridgeContext.Provider>
        </CaptureBridgeContext.Provider>
      </AudioPreviewBridgeContext.Provider>
    </ErrorContext.Provider>
  );
}
