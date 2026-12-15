import { useCallback, useId, useState } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { Button } from '../../../shared/ui';
import { usePopup } from '../../../shared/ui/usePopup';
import {
  customAgentRequest,
  effortLabel,
  partitionSessionConfigs,
  toMutableAgent,
  type AgentLike,
  type SessionConfig,
} from './agent-settings-helpers';
import { AgentModelPickerPopover } from './AgentModelPickerPopover';
import { CustomAgentDialog } from './CustomAgentDialog';
import { ProviderGlyph } from './ProviderGlyph';
import { buildTriggerTitle, useAgentModelPickerState } from './useAgentModelPickerState';
import s from './AgentModelPicker.module.css';

export { partitionSessionConfigs };

function useSavingRunner() {
  const [saving, setSaving] = useState(false);
  async function run(task: () => Promise<void>) {
    if (saving) return;
    setSaving(true);
    try {
      await task();
    } finally {
      setSaving(false);
    }
  }
  return { saving, run };
}

/**
 * 参考 T3 Code 的统一模型/思考深度选择器：
 * 输入栏仅留单胶囊；点击展开三栏浮层，左侧通道轨直接浏览各通道本机缓存模型，
 * 点选具体模型或思考深度时原子切换通道并同步配置。
 */
export function AgentModelPicker({
  preferred,
  detected = [],
  agentConfigs = {},
  activeAgentId,
  connectionStatus,
  configOptions,
  send,
}: {
  preferred: WorkbenchSnapshot['preferredAgent'];
  detected?: WorkbenchSnapshot['detectedAgents'];
  agentConfigs?: WorkbenchSnapshot['agentConfigs'];
  activeAgentId?: string | undefined;
  connectionStatus?: WorkbenchSnapshot['session']['connection']['status'] | undefined;
  configOptions: readonly SessionConfig[];
  send: Send;
}) {
  const { open, setOpen, trigger, panel } = usePopup();
  const [query, setQuery] = useState('');
  const [browsingId, setBrowsingId] = useState<string>('auto');
  const [extrasOpen, setExtrasOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const { saving, run: withSaving } = useSavingRunner();
  const { saving: refreshing, run: withRefreshing } = useSavingRunner();
  const popupId = useId();
  const closePopup = useCallback(() => setOpen(false), [setOpen]);
  const state = useAgentModelPickerState({
    preferred,
    detected,
    agentConfigs,
    activeAgentId,
    configOptions,
    browsingId,
    query,
    open,
    send,
    close: closePopup,
  });

  const title = buildTriggerTitle(
    state.effectiveProviderId,
    state.activeModelLabel,
    state.activeThinkingLabel,
    state.channelFallbackLabel,
  );

  const refreshBrowsed = () =>
    void withRefreshing(() =>
      send({
        type: 'refresh_agent_catalog',
        ...(state.browsedAgent ? { agent: toMutableAgent(state.browsedAgent) } : {}),
      }).then(() => undefined),
    );
  const selectChannel = (agent: AgentLike | null) =>
    void withSaving(() =>
      send({
        type: 'set_preferred_agent',
        preferredAgent: agent ? toMutableAgent(agent) : null,
      }).then(() => undefined),
    );
  const applyOption = (id: string, value: string, closeAfter?: boolean) =>
    void withSaving(async () => {
      const target =
        !state.browsedIsCurrent && state.browsedAgent
          ? toMutableAgent(state.browsedAgent)
          : undefined;
      await send({ type: 'set_session_config', id, value, ...(target ? { agent: target } : {}) });
      if (closeAfter) setOpen(false);
    });

  return (
    <>
      <Button
        ref={trigger}
        variant="ghost"
        className={s.trigger}
        role="combobox"
        aria-label="智能体通道"
        aria-expanded={open}
        aria-controls={open ? popupId : undefined}
        data-value={state.current}
        disabled={saving}
        title={title}
        onClick={() => {
          if (!open) {
            setQuery('');
            setBrowsingId(state.current);
          }
          setOpen(!open);
        }}
      >
        <span className={s.triggerGlyph}>
          <ProviderGlyph id={state.effectiveProviderId} size={15} />
        </span>
        <span className={s.triggerModel}>
          {state.activeModelLabel ?? state.channelFallbackLabel}
        </span>
        {state.activeModelLabel && state.activeThinkingLabel && (
          <span className={s.triggerEffort}>{effortLabel(state.activeThinkingLabel)}</span>
        )}
      </Button>

      {open && (
        <AgentModelPickerPopover
          {...state}
          popupId={popupId}
          panelRef={panel}
          browsingId={browsingId}
          query={query}
          refreshing={refreshing}
          extrasOpen={extrasOpen}
          connectionStatus={connectionStatus}
          onClose={closePopup}
          onBrowse={(id) => {
            setBrowsingId(id);
            setQuery('');
          }}
          onOpenCustom={() => {
            setOpen(false);
            setEditing(true);
          }}
          onQueryChange={setQuery}
          onRefresh={refreshBrowsed}
          onSelectChannel={selectChannel}
          onApplyOption={applyOption}
          onToggleExtras={() => setExtrasOpen((v) => !v)}
        />
      )}

      {editing && (
        <CustomAgentDialog
          preferred={preferred}
          saving={saving}
          onClose={() => setEditing(false)}
          onSubmit={(formData) =>
            withSaving(async () => {
              if (await send(customAgentRequest(formData))) setEditing(false);
            })
          }
        />
      )}
    </>
  );
}
