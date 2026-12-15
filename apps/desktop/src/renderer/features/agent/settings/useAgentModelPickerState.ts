import { useEffect, useMemo } from 'react';
import {
  AGENT_PRESETS,
  BUILTIN_DIRECTOR,
  agentCacheKey,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import {
  AGENT_LONG_LABELS,
  AGENT_NAMES,
  effortLabel,
  partitionSessionConfigs,
  sameAgent,
  toMutableAgent,
  type AgentLike,
  type SessionConfig,
} from './agent-settings-helpers';

export function buildTriggerTitle(
  providerId: string,
  modelLabel: string | undefined,
  thinkingLabel: string | undefined,
  fallback: string,
): string {
  if (!modelLabel) return fallback;
  const provider = AGENT_NAMES[providerId] ?? providerId;
  const thinking = thinkingLabel ? ' · ' + effortLabel(thinkingLabel) : '';
  return `${provider} · ${modelLabel}${thinking}`;
}

function resolveChannelFallbackLabel(
  current: string,
  autoLabel: string,
  preferred: WorkbenchSnapshot['preferredAgent'],
): string {
  if (current === 'auto') return autoLabel;
  if (current === 'current') return (preferred?.id ?? '自定义') + '（自定义）';
  return AGENT_LONG_LABELS[current] ?? current;
}

function resolveBrowsedAgent(
  browsingId: string,
  effectiveAgent: AgentLike | null,
  preferred: WorkbenchSnapshot['preferredAgent'],
  visiblePresets: readonly AgentLike[],
): AgentLike | null {
  if (browsingId === 'auto') return effectiveAgent;
  if (browsingId === 'current') return preferred;
  return visiblePresets.find((a) => a.id === browsingId) ?? effectiveAgent;
}

function selectCachedConfigs(
  useLive: boolean,
  configOptions: readonly SessionConfig[],
  agent: AgentLike | null,
  agentConfigs: WorkbenchSnapshot['agentConfigs'],
): readonly SessionConfig[] {
  if (useLive && configOptions.length > 0) return configOptions;
  return agent ? (agentConfigs[agentCacheKey(agent)] ?? []) : [];
}

function filterModelOptions(model: SessionConfig | undefined, query: string) {
  if (!model) return [];
  const q = query.trim().toLowerCase();
  if (!q) return model.options;
  return model.options.filter(
    (opt) => opt.label.toLowerCase().includes(q) || opt.id.toLowerCase().includes(q),
  );
}

function activeOptionLabel(config: SessionConfig | undefined): string | undefined {
  return config?.options.find((o) => o.id === config.value)?.label;
}

function useModelShortcuts(input: {
  open: boolean;
  model: SessionConfig | undefined;
  filteredModels: readonly SessionConfig['options'][number][];
  browsedIsCurrent: boolean;
  browsedAgent: AgentLike | null;
  send: Send;
  close: () => void;
}) {
  const { open, model, filteredModels, browsedIsCurrent, browsedAgent, send, close } = input;
  // 浮层打开时支持 ⌘1–⌘9 快捷切换当前浏览列表中的模型，与提示徽标一致。
  useEffect(() => {
    if (!open || !model || filteredModels.length === 0) return;
    const modelId = model.id;
    const target = !browsedIsCurrent && browsedAgent ? toMutableAgent(browsedAgent) : undefined;
    function onKeyDown(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || !/^[1-9]$/.test(e.key)) return;
      const chosen = filteredModels[Number(e.key) - 1];
      if (!chosen) return;
      e.preventDefault();
      e.stopPropagation();
      void send({
        type: 'set_session_config',
        id: modelId,
        value: chosen.id,
        ...(target ? { agent: target } : {}),
      });
      close();
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, model, filteredModels, browsedIsCurrent, browsedAgent, send, close]);
}

function computeChannelMeta(
  preferred: WorkbenchSnapshot['preferredAgent'],
  detected: WorkbenchSnapshot['detectedAgents'],
  activeAgentId: string | undefined,
) {
  const otherPresets = (detected.length ? detected : AGENT_PRESETS).filter(
    (a) => a.id !== BUILTIN_DIRECTOR.id,
  );
  const visiblePresets = [BUILTIN_DIRECTOR, ...otherPresets];
  const matchedPreset = visiblePresets.find((agent) => sameAgent(agent, preferred));
  const current = matchedPreset?.id ?? (preferred ? 'current' : 'auto');
  // 自动探测的首选项可能与实际握手不同，内置模型切换只能更新当前会话。
  const effectiveAgent =
    activeAgentId === BUILTIN_DIRECTOR.id ? BUILTIN_DIRECTOR : (preferred ?? detected[0] ?? null);
  const effectiveProviderId = activeAgentId ?? effectiveAgent?.id ?? 'auto';
  const firstDetected = detected[0];
  const autoLabel = firstDetected
    ? '自动探测 · ' + (AGENT_NAMES[firstDetected.id] ?? firstDetected.id)
    : '自动探测';
  return {
    otherPresets,
    visiblePresets,
    current,
    effectiveAgent,
    effectiveProviderId,
    autoLabel,
    channelFallbackLabel: resolveChannelFallbackLabel(current, autoLabel, preferred),
  };
}

/** 聚合模型选择器的通道列表、本地缓存配置、搜索结果与 ⌘1–⌘9 快捷键。 */
export function useAgentModelPickerState(input: {
  preferred: WorkbenchSnapshot['preferredAgent'];
  detected: WorkbenchSnapshot['detectedAgents'];
  agentConfigs: WorkbenchSnapshot['agentConfigs'];
  activeAgentId: string | undefined;
  configOptions: readonly SessionConfig[];
  browsingId: string;
  query: string;
  open: boolean;
  send: Send;
  close: () => void;
}) {
  const { preferred, detected, agentConfigs, activeAgentId, configOptions, browsingId, query } =
    input;
  const meta = useMemo(
    () => computeChannelMeta(preferred, detected, activeAgentId),
    [preferred, detected, activeAgentId],
  );
  // 触发胶囊：优先显示活跃会话配置，未完成握手前直接读取当前通道的本地缓存，保证 0ms 秒显。
  const activePart = useMemo(
    () =>
      partitionSessionConfigs(
        selectCachedConfigs(true, configOptions, meta.effectiveAgent, agentConfigs),
      ),
    [configOptions, meta.effectiveAgent, agentConfigs],
  );
  const browsedAgent = useMemo(
    () => resolveBrowsedAgent(browsingId, meta.effectiveAgent, preferred, meta.visiblePresets),
    [browsingId, meta.effectiveAgent, preferred, meta.visiblePresets],
  );
  const browsedIsCurrent =
    browsingId === meta.current ||
    Boolean(browsedAgent && meta.effectiveAgent && sameAgent(browsedAgent, meta.effectiveAgent));
  const browsedPart = useMemo(
    () =>
      partitionSessionConfigs(
        selectCachedConfigs(browsedIsCurrent, configOptions, browsedAgent, agentConfigs),
      ),
    [browsedIsCurrent, configOptions, browsedAgent, agentConfigs],
  );
  const filteredModels = useMemo(
    () => filterModelOptions(browsedPart.model, query),
    [browsedPart.model, query],
  );

  useModelShortcuts({
    open: input.open,
    model: browsedPart.model,
    filteredModels,
    browsedIsCurrent,
    browsedAgent,
    send: input.send,
    close: input.close,
  });

  return {
    ...meta,
    activeModelLabel: activeOptionLabel(activePart.model),
    activeThinkingLabel: activeOptionLabel(activePart.thinking),
    browsedAgent,
    browsedIsCurrent,
    browsedProviderId: browsedAgent?.id ?? meta.effectiveProviderId,
    model: browsedPart.model,
    modelOptionLabel: activeOptionLabel(browsedPart.model),
    thinking: browsedPart.thinking,
    extras: browsedPart.extras,
    filteredModels,
  };
}
