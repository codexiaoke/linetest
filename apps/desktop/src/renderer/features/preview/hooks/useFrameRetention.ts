import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PreparedWorkScenes } from '@linetest/scene-runtime';

/**
 * 等待新帧解码/渲染期间继续保留上一张完整画面的最长时间上限（毫秒），按单个取帧请求计时。
 * 取值依据：
 * - 真机实测长 GOP 原件正常 seek 的 p95 约 155 ms；
 * - 535 MB 大文件冷启动首帧约 500 ms；
 * 1,000 ms 足以覆盖正常 seek 与大文件首帧；连续拖动时随请求帧变化重置计时以持续保留上一张完整画面，
 * 仅当单个取帧请求挂起超过上限（如 403 空正文导致等待 10 s seek 超时）时切到占位，避免长时间滞留时间不匹配的旧帧。
 * 仅用于工作台 UI 预览显示，严禁进入 scene-runtime 或成片导出路径。
 */
export const STALE_FRAME_HOLD_MS = 1_000;

/**
 * 在视频 seek、自定义源码或 Canvas 2D / Three.js 首帧渲染期间保留同一场景的最后一张完整画面，
 * 避免闪空或黑屏；同场景旧帧滞留超过 STALE_FRAME_HOLD_MS 后切到占位，等待结束后恢复正常显示。
 */
export function useFrameRetention<T>({
  scene,
  frame,
  waiting,
  rendered,
}: {
  scene: PreparedWorkScenes | null | undefined;
  frame: number;
  waiting: boolean;
  rendered: T | undefined;
}) {
  const previous = useRef<
    { scene: PreparedWorkScenes | null | undefined; rendered: T } | undefined
  >(undefined);
  const [expiredRequest, setExpiredRequest] = useState<
    { scene: PreparedWorkScenes | null | undefined; frame: number } | undefined
  >(undefined);
  // 新投影只能沿用前台像素，不能沿用旧场景的求值、命中区域和引用。
  const last = previous.current?.scene === scene ? previous.current : undefined;
  const holdingStaleFrame = waiting && last !== undefined;
  const staleHoldExpired =
    holdingStaleFrame &&
    expiredRequest !== undefined &&
    expiredRequest.scene === scene &&
    expiredRequest.frame === frame;

  useLayoutEffect(() => {
    if (holdingStaleFrame) return;
    previous.current = !waiting && rendered !== undefined ? { scene, rendered } : undefined;
    setExpiredRequest(undefined);
  }, [waiting, holdingStaleFrame, scene, rendered]);

  useEffect(() => {
    if (!holdingStaleFrame || staleHoldExpired) return;
    // 按单个取帧请求（scene + frame）计时：连续拖动时 frame 持续变化会重置计时器并继续保留最后一张完整画面；
    // 仅当停留在同一帧的取帧请求挂起超过 STALE_FRAME_HOLD_MS 时，才切到「素材帧待解码」占位。
    const timer = setTimeout(() => {
      setExpiredRequest({ scene, frame });
    }, STALE_FRAME_HOLD_MS);
    return () => clearTimeout(timer);
  }, [holdingStaleFrame, staleHoldExpired, scene, frame, last]);

  // 首帧未完成时由显示槽继续持有原画面，求值层不向新投影回传旧场景。
  if (waiting && !staleHoldExpired)
    return { displayed: last?.rendered, displayedScene: last?.scene };
  return { displayed: rendered, displayedScene: scene };
}
