import { useCallback, useEffect, useState } from 'react';

const AGENT_WIDTH_STORAGE_KEY = 'linetest.agentPanelWidth';
export const AGENT_WIDTH_DEFAULT = 460;
export const AGENT_WIDTH_MIN = 320;
export const AGENT_WIDTH_MAX = 760;

/** 按视口比例限制 AI 导演侧栏宽度，防止窄窗挤占成片预览。 */
export function clampAgentWidth(width: number, viewportWidth?: number): number {
  const dynamicMax =
    viewportWidth && viewportWidth > 0
      ? Math.max(AGENT_WIDTH_MIN, Math.min(AGENT_WIDTH_MAX, Math.floor(viewportWidth * 0.56)))
      : AGENT_WIDTH_MAX;
  return Math.round(Math.min(dynamicMax, Math.max(AGENT_WIDTH_MIN, width)));
}

function readStoredAgentWidth(): number | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    const raw = window.localStorage.getItem(AGENT_WIDTH_STORAGE_KEY);
    if (!raw) return undefined;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampAgentWidth(parsed, window.innerWidth) : undefined;
  } catch {
    return undefined;
  }
}

/** 管理右侧 AI 导演栏宽度、窗口缩放夹紧与本地存储持久化。 */
export function useAgentPanelWidth() {
  const [agentWidth, setAgentWidth] = useState<number | undefined>(readStoredAgentWidth);
  const [resizingAgent, setResizingAgent] = useState(false);

  useEffect(() => {
    const onResize = () => {
      setAgentWidth((current) =>
        current === undefined ? undefined : clampAgentWidth(current, window.innerWidth),
      );
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const persistAgentWidth = useCallback((next: number | undefined) => {
    setAgentWidth(next);
    try {
      if (next === undefined) window.localStorage.removeItem(AGENT_WIDTH_STORAGE_KEY);
      else window.localStorage.setItem(AGENT_WIDTH_STORAGE_KEY, String(next));
    } catch {
      // 隐私模式或存储受限时忽略持久化
    }
  }, []);

  return { agentWidth, setAgentWidth, resizingAgent, setResizingAgent, persistAgentWidth };
}
