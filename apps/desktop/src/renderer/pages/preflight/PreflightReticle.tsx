import { useEffect, useState, type ReactNode } from 'react';
import { BrandMark } from '../../shared/ui';
import s from './StudioPreflight.module.css';

/** 系统切换为减少动态效果时，同时停止时间码和首开等待。 */
export function useReducedMotion() {
  const [query] = useState(() => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)'));
  const [reduced, setReduced] = useState(query?.matches ?? false);
  useEffect(() => {
    const sync = () => setReduced(Boolean(query?.matches));
    query?.addEventListener('change', sync);
    return () => query?.removeEventListener('change', sync);
  }, [query]);
  return reduced;
}

/** 时间码只刷新这一个节点。停止后保留末帧，不让屏幕阅读器逐帧播报。 */
function Timecode({ ticking }: { ticking: boolean }) {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (!ticking) return;
    const start = performance.now();
    function advance(now: number) {
      setFrame(Math.max(0, Math.floor(((now - start) * 60) / 1000)));
      handle = requestAnimationFrame(advance);
    }
    let handle = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(handle);
  }, [ticking]);
  const code = [216000, 3600, 60, 1]
    .map((unit) => String(Math.floor(frame / unit) % 60).padStart(2, '0'))
    .join(':');
  return (
    <span className={s.timecode} aria-hidden="true">
      PREFLIGHT {code}
    </span>
  );
}

/** 连接前后共用同一套画框、标尺与光轴，宽幅配置时只收起准星。 */
export function PreflightReticle({
  running,
  reduced,
  state,
  children,
}: {
  running: boolean;
  reduced: boolean;
  state: 'loading' | 'error' | 'checking' | 'ready' | 'manual' | 'setup';
  children: ReactNode;
}) {
  return (
    <div className={s.frame} data-state={state} data-running={running}>
      <span className={s.brackets} aria-hidden="true" />
      <div className={s.meter}>
        <strong>Linetest</strong>
        <Timecode ticking={running && !reduced} />
      </div>
      {state !== 'setup' && (
        <div className={s.optics} aria-hidden="true">
          <div className={s.target}>
            <BrandMark size={38} />
          </div>
          {running && <span className={s.beam} />}
        </div>
      )}
      {children}
    </div>
  );
}
