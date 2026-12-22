import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type CSSProperties,
} from 'react';
import { RefreshIcon } from '@hugeicons/core-free-icons';
import {
  Button,
  Dialog,
  ErrorBanner,
  ErrorContext,
  FieldLabel,
  Icon,
  TextArea,
} from '../shared/ui';
import { isMacPlatform, isWindowsPlatform } from '../shared/model';
import type { WorkbenchSnapshot, DesktopBridgeApi } from '@linetest/contracts';

import {
  useWorkSnapshot,
  useEditorSession,
  workKey,
  AssetReaderContext,
  AssetUnderstandingContext,
  AssetCache,
  AudioPreviewBridge,
  AudioPreviewBridgeContext,
  CaptureBridge,
  CaptureBridgeContext,
  CoverBridge,
  CoverBridgeContext,
  SceneBridge,
  SceneBridgeContext,
} from '../shared/state';
import { CaptureHudPage } from '../pages/capture-hud';
import { StartupFrame, StudioPreflightOverlay } from '../pages/preflight';
import { AppRouter } from './AppRouter';
import { primitives as ui } from '../shared/styles';
import s from './DesktopApp.module.css';
interface WindowControlsOverlayLike extends EventTarget {
  readonly visible: boolean;
  getTitlebarAreaRect(): DOMRect;
}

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
  const isMac = isMacPlatform();
  const isWin = isWindowsPlatform();
  const [winRightInset, setWinRightInset] = useState<number>();
  useEffect(() => {
    if (!isWin || hud || typeof navigator === 'undefined' || typeof window === 'undefined') return;
    const overlay = (navigator as Navigator & { windowControlsOverlay?: WindowControlsOverlayLike })
      .windowControlsOverlay;
    if (!overlay) return;
    const sync = () => {
      if (!overlay.visible) {
        setWinRightInset(0);
        return;
      }
      const rect = overlay.getTitlebarAreaRect();
      if (!Number.isFinite(rect.width) || rect.width <= 0) {
        setWinRightInset(undefined);
        return;
      }
      setWinRightInset(Math.max(0, Math.round(window.innerWidth - (rect.x + rect.width))));
    };
    sync();
    overlay.addEventListener('geometrychange', sync);
    window.addEventListener('resize', sync);
    return () => {
      overlay.removeEventListener('geometrychange', sync);
      window.removeEventListener('resize', sync);
    };
  }, [isWin, hud]);
  const rootStyle =
    isWin && !hud && winRightInset !== undefined
      ? ({ '--ui-titlebar-right-inset': `${winRightInset}px` } as CSSProperties)
      : undefined;
  return (
    <main
      id="workbench"
      className={hud ? ui.workbench + ' ' + s.hud : ui.workbench}
      data-theme={snapshot?.uiTheme ?? 'dark'}
      data-macos={isMac ? 'true' : undefined}
      data-windows={isWin && !hud ? 'true' : undefined}
      style={rootStyle}
    >
      {children}
    </main>
  );
}
const splashDragStrip = <div className={s.splashDragStrip} aria-hidden="true" />;

/** 连接前复用体检画框；正常加载不闪现重试操作，也不等待首开节拍。 */
export function StartupSplash({ error, onReload }: { error: string; onReload: () => void }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (error) return;
    const timer = setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(timer);
  }, [error]);
  const failed = Boolean(error);
  return (
    <>
      {splashDragStrip}
      <StartupFrame failed={failed}>
        <div className={s.splashCopy}>
          <strong>{failed ? '无法连接本地工作台，请重试载入' : '正在准备创作空间…'}</strong>
          {!failed && !slow && (
            <div className={s.waiting} aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
            </div>
          )}
          {(failed || slow) && (
            <Button size="sm" variant={failed ? 'primary' : 'subtle'} onClick={onReload}>
              <Icon icon={RefreshIcon} size={14} />
              重新载入
            </Button>
          )}
        </div>
      </StartupFrame>
    </>
  );
}

/** 手动轮次独立于首开标记，关闭后同轮迟到的快照不能再次打开浮层。 */
function activePreflight(
  snapshot: WorkbenchSnapshot | undefined,
  hud: boolean,
  dismissedManualRunId: number,
) {
  if (hud || !snapshot) return;
  const { trigger, runId, status } = snapshot.preflight;
  if (trigger === 'manual')
    return runId > 0 && runId !== dismissedManualRunId ? snapshot : undefined;
  return !snapshot.onboardingCompleted && status !== 'idle' ? snapshot : undefined;
}

/** 草稿留在窗口内，避免切换作品后把创作要求填进别的对话。 */
function WorkbenchFeedback(props: { text: string | undefined; reason: string; close: () => void }) {
  const { text, reason, close } = props;
  if (!text) return <ErrorBanner />;
  return (
    <Dialog title="创作要求未能发送" close={close}>
      <FieldLabel>
        {reason} 这段话还没有发给导演，请复制后在对应作品的对话框里重新发送。
        <TextArea readOnly rows={5} value={text} />
      </FieldLabel>
    </Dialog>
  );
}

/** 固定预加载桥的 React 入口，所有请求的异常收敛到可关闭的错误条。 */
export function DesktopApp({ bridge }: { bridge: DesktopBridgeApi }) {
  const { snapshot, send, error, setError, report, unsentPrompt, setUnsentPrompt } =
    useWorkSnapshot(bridge);
  const hud =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('mode') === 'capture-hud';
  const [dismissedManualRunId, setDismissedManualRunId] = useState(0);
  const active = activePreflight(snapshot, hud, dismissedManualRunId);
  const key = workKey(snapshot?.view);
  const session = useEditorSession(key);
  const dismiss = useCallback(() => setError(''), [setError]);
  const errorContext = useMemo(() => ({ message: error, dismiss }), [error, dismiss]);
  const assets = snapshot?.view.status !== 'empty' ? snapshot?.view.work.assets : undefined;
  const cache = useMemo(
    () => (key && bridge.readAsset ? new AssetCache(bridge.readAsset) : undefined),
    [bridge, key],
  );
  const capture = useMemo(
    () => (key ? new CaptureBridge(bridge, report) : undefined),
    [key, bridge, report],
  );
  // 拒绝或撤回后，新卡可复用同一暂存文件名。源码缓存只在同一作品的同一次单卡或方案试看内有效。
  const sceneKey =
    snapshot?.view.status === 'preview'
      ? key + ':' + (snapshot.view.cardId ?? snapshot.view.planId)
      : key;
  const sceneBridge = useMemo(
    () => (sceneKey ? new SceneBridge(bridge) : undefined),
    [sceneKey, bridge],
  );
  const audioPreview = useMemo(() => new AudioPreviewBridge(bridge), [bridge]);
  const coverBridge = useMemo(() => new CoverBridge(bridge), [bridge]);
  useEffect(() => () => coverBridge.dispose(), [coverBridge]);
  useLayoutEffect(() => cache?.retain(assets ?? []), [cache, assets]);
  return (
    <ErrorContext.Provider value={errorContext}>
      <CoverBridgeContext.Provider value={coverBridge}>
        <AudioPreviewBridgeContext.Provider value={audioPreview}>
          <CaptureBridgeContext.Provider value={capture}>
            <SceneBridgeContext.Provider value={sceneBridge}>
              <AssetReaderContext.Provider value={cache}>
                <AssetUnderstandingContext.Provider value={bridge.readAssetUnderstanding}>
                  <WorkbenchRoot snapshot={snapshot} hud={hud}>
                    {hud && snapshot && <CaptureHudPage snapshot={snapshot} send={send} />}
                    {!hud &&
                      (snapshot ? (
                        <div className={s.route} inert={Boolean(active)}>
                          <AppRouter
                            session={session}
                            snapshot={snapshot}
                            send={send}
                            report={report}
                          />
                        </div>
                      ) : (
                        <StartupSplash error={error} onReload={() => window.location.reload()} />
                      ))}
                    {active ? (
                      <>
                        {splashDragStrip}
                        <StudioPreflightOverlay
                          key={
                            active.preflight.trigger === 'manual'
                              ? 'manual'
                              : active.preflight.runId
                          }
                          snapshot={active}
                          mode={active.preflight.trigger}
                          send={send}
                          onDismiss={() => setDismissedManualRunId(active.preflight.runId)}
                        />
                      </>
                    ) : (
                      <WorkbenchFeedback
                        text={unsentPrompt}
                        reason={error}
                        close={() => setUnsentPrompt(undefined)}
                      />
                    )}
                  </WorkbenchRoot>
                </AssetUnderstandingContext.Provider>
              </AssetReaderContext.Provider>
            </SceneBridgeContext.Provider>
          </CaptureBridgeContext.Provider>
        </AudioPreviewBridgeContext.Provider>
      </CoverBridgeContext.Provider>
    </ErrorContext.Provider>
  );
}
