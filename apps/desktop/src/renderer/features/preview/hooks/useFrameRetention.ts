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
  const last = previous.current;
  // 仅在同一场景内持有旧帧且继续等待时计入旧帧滞留上限；首帧等待（last 为空）与换场景（last.scene !== scene）保持既有行为不变。
  const holdingStaleFrame = waiting && last !== undefined && last.scene === scene;
  const staleHoldExpired =
    holdingStaleFrame &&
    expiredRequest !== undefined &&
    expiredRequest.scene === scene &&
    expiredRequest.frame === frame;

  useLayoutEffect(() => {
    if (!waiting) previous.current = rendered !== undefined ? { scene, rendered } : undefined;
    if (!holdingStaleFrame) setExpiredRequest(undefined);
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

  // 新场景首帧等待真实媒体与自定义画面均就绪后再切换 iframe 的 key，避免先挂载占位文档导致漏绘；
  // 同场景旧帧滞留超过 STALE_FRAME_HOLD_MS 后改为渲染当前帧（呈现「素材帧待解码」占位），等待结束后恢复正常逻辑。
  const holdPrevious = waiting && (!holdingStaleFrame || !staleHoldExpired);
  return {
    displayed: holdPrevious ? last?.rendered : rendered,
    displayedScene: holdPrevious ? last?.scene : scene,
  };
}
