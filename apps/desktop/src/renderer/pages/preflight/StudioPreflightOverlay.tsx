import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { isAnyDirectorReady, type Send } from '../../shared/model';
import { Button, ErrorBanner } from '../../shared/ui';
import { PreflightCheckList } from './PreflightCheckList';
import { PreflightDirectorSlot } from './PreflightDirectorSlot';
import { PreflightReticle, useReducedMotion } from './PreflightReticle';
import s from './StudioPreflight.module.css';

/** 启动时不推断未收到的体检结果，保留连接失败和慢启动的重试入口。 */
export function StartupFrame({ failed, children }: { failed: boolean; children: ReactNode }) {
  const reduced = useReducedMotion();
  return (
    <div className={s.stage} role="status" aria-live="polite">
      <PreflightReticle state={failed ? 'error' : 'loading'} running={!failed} reduced={reduced}>
        {children}
      </PreflightReticle>
    </div>
  );
}

interface Props {
  snapshot: WorkbenchSnapshot;
  mode: 'first_run' | 'manual';
  send: Send;
  onDismiss: () => void;
}

/** 节拍从挂载开始计时，不随快照刷新重置。进入配置后必须由用户决定何时离开。 */
function useFirstRun(snapshot: WorkbenchSnapshot, manual: boolean, send: Send) {
  const reduced = useReducedMotion();
  const [elapsed, setElapsed] = useState(false);
  const [setup, setSetup] = useState(false);
  const [failed, setFailed] = useState(false);
  const directorReady = isAnyDirectorReady(snapshot);
  const finished = !manual && (reduced || elapsed) && snapshot.preflight.status === 'completed';
  if (finished && !directorReady && !setup) setSetup(true);
  const ready = finished && directorReady && !setup;

  const finish = useCallback(async () => {
    if (!(await send({ type: 'complete_onboarding' }))) setFailed(true);
  }, [send]);

  useEffect(() => {
    if (manual || reduced) return;
    const timer = setTimeout(() => setElapsed(true), 1200);
    return () => clearTimeout(timer);
  }, [manual, reduced]);

  useEffect(() => {
    if (!ready || failed) return;
    const timer = setTimeout(() => void finish(), reduced ? 0 : 450);
    return () => clearTimeout(timer);
  }, [ready, reduced, finish, failed]);

  return { reduced, setup, ready, directorReady, failed, finish };
}

/** 路由留在原位，浮层接管焦点；复查结束后恢复触发按钮和原滚动位置。 */
export function StudioPreflightOverlay({ snapshot, mode, send, onDismiss }: Props) {
  const { preflight } = snapshot;
  const manual = mode === 'manual';
  const running = preflight.status === 'running';
  const { reduced, setup, ready, directorReady, failed, finish } = useFirstRun(
    snapshot,
    manual,
    send,
  );
  const dialog = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const previous = document.activeElement;
    dialog.current?.focus({ preventScroll: true });
    return () => {
      // 等 React 清除路由上的 inert 再恢复焦点，避免浏览器静默拒绝 focus。
      queueMicrotask(() => {
        if (previous instanceof HTMLElement && previous.isConnected)
          previous.focus({ preventScroll: true });
      });
    };
  }, []);

  useEffect(() => {
    if (!manual) return;
    // 重新体检会禁用触发按钮，焦点可能退回文档，此时 Escape 仍应有效。
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      onDismiss();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [manual, onDismiss]);

  const reticleState = manual ? 'manual' : setup ? 'setup' : ready ? 'ready' : 'checking';
  // 首开节拍尚未结束时保持光学扫描与时间码推进，避免高速机型探测秒完后画框提前静止。
  const scanning = running || reticleState === 'checking';

  return (
    <div
      ref={dialog}
      tabIndex={-1}
      className={s.stage}
      role="dialog"
      aria-modal="true"
      aria-label="片场环境体检"
      data-leaving={ready && !failed}
    >
      <PreflightReticle
        key={preflight.runId}
        state={reticleState}
        running={scanning}
        reduced={reduced}
      >
        {!setup && (
          <h2 className={s.title} aria-live="polite">
            {ready ? '片场已就绪' : manual ? '片场环境体检' : '片场开机自检'}
          </h2>
        )}
        <PreflightCheckList
          preflight={preflight}
          manual={manual}
          compact={setup}
          directorReady={directorReady}
        />
        {setup && (
          <PreflightDirectorSlot
            snapshot={snapshot}
            send={send}
            ready={directorReady}
            onFinish={finish}
          />
        )}
        {ready && failed && (
          <Button variant="primary" onClick={finish}>
            重试进入创作空间
          </Button>
        )}
        {manual && (
          <footer className={s.actions}>
            <Button
              variant="subtle"
              size="md"
              disabled={running}
              onClick={() => void send({ type: 'run_environment_preflight' })}
            >
              重新体检
            </Button>
            <Button variant="primary" size="md" onClick={onDismiss}>
              完成
            </Button>
          </footer>
        )}
      </PreflightReticle>
      <ErrorBanner />
    </div>
  );
}
