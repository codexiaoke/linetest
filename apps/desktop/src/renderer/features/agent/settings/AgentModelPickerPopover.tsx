import type { RefObject } from 'react';
import { BUILTIN_DIRECTOR, type WorkbenchSnapshot } from '@linetest/contracts';
import { PlusSignIcon, RefreshIcon, Search01Icon } from '@hugeicons/core-free-icons';
import { Button, Icon, TextField } from '../../../shared/ui';
import popupStyles from '../../../shared/ui/Popup.module.css';
import {
  AGENT_LONG_LABELS,
  AGENT_NAMES,
  type AgentLike,
  type SessionConfig,
} from './agent-settings-helpers';
import {
  ChannelFallbackList,
  EmptyChannelNotice,
  ExtrasFooter,
  ModelOptionList,
  ThinkingColumn,
} from './AgentModelPickerLists';
import { ProviderGlyph } from './ProviderGlyph';
import s from './AgentModelPicker.module.css';

export interface AgentModelPickerPopoverProps {
  readonly popupId: string;
  readonly panelRef: RefObject<HTMLDivElement | null>;
  readonly current: string;
  readonly browsingId: string;
  readonly autoLabel: string;
  readonly otherPresets: readonly AgentLike[];
  readonly visiblePresets: readonly AgentLike[];
  readonly browsedAgent: AgentLike | null;
  readonly browsedIsCurrent: boolean;
  readonly browsedProviderId: string;
  readonly model: SessionConfig | undefined;
  readonly modelOptionLabel: string | undefined;
  readonly thinking: SessionConfig | undefined;
  readonly extras: readonly SessionConfig[];
  readonly filteredModels: readonly SessionConfig['options'][number][];
  readonly query: string;
  readonly refreshing: boolean;
  readonly extrasOpen: boolean;
  readonly connectionStatus: WorkbenchSnapshot['session']['connection']['status'] | undefined;
  readonly onClose: () => void;
  readonly onBrowse: (id: string) => void;
  readonly onOpenCustom: () => void;
  readonly onQueryChange: (value: string) => void;
  readonly onRefresh: () => void;
  readonly onSelectChannel: (agent: AgentLike | null) => void;
  readonly onApplyOption: (id: string, value: string, closeAfter?: boolean) => void;
  readonly onToggleExtras: () => void;
}

function ChannelRail({
  browsingId,
  autoLabel,
  otherPresets,
  onBrowse,
  onOpenCustom,
}: {
  browsingId: string;
  autoLabel: string;
  otherPresets: readonly AgentLike[];
  onBrowse: (id: string) => void;
  onOpenCustom: () => void;
}) {
  const builtinTitle = AGENT_LONG_LABELS[BUILTIN_DIRECTOR.id] ?? BUILTIN_DIRECTOR.id;
  return (
    <div className={s.rail} role="tablist" aria-label="本地通道">
      <Button
        iconOnly
        className={s.railBtn}
        data-active={browsingId === BUILTIN_DIRECTOR.id || undefined}
        aria-label={builtinTitle}
        title={builtinTitle}
        onClick={() => onBrowse(BUILTIN_DIRECTOR.id)}
      >
        <ProviderGlyph id={BUILTIN_DIRECTOR.id} size={16} />
      </Button>
      <Button
        iconOnly
        className={s.railBtn}
        data-active={browsingId === 'auto' || undefined}
        aria-label={autoLabel}
        title={autoLabel}
        onClick={() => onBrowse('auto')}
      >
        <ProviderGlyph id="auto" size={16} />
      </Button>
      {otherPresets.map((agent) => {
        const title = AGENT_LONG_LABELS[agent.id] ?? agent.id;
        return (
          <Button
            key={agent.id}
            iconOnly
            className={s.railBtn}
            data-active={browsingId === agent.id || undefined}
            aria-label={title}
            title={title}
            onClick={() => onBrowse(agent.id)}
          >
            <ProviderGlyph id={agent.id} size={16} />
          </Button>
        );
      })}
      <div className={s.railSpacer} />
      <Button
        iconOnly
        className={s.railBtn}
        data-active={browsingId === 'current' || undefined}
        aria-label="自定义命令…"
        title="自定义命令…"
        onClick={onOpenCustom}
      >
        <Icon icon={PlusSignIcon} size={15} />
      </Button>
    </div>
  );
}

/** 三栏模型/通道浮层：左侧通道轨、中间搜索与模型/通道列表、右侧思考深度与底部高级选项。 */
export function AgentModelPickerPopover(props: AgentModelPickerPopoverProps) {
  const { browsedAgent, browsedIsCurrent, browsedProviderId, model, thinking, query, onClose } =
    props;
  const searchPlaceholder =
    model && browsedProviderId === BUILTIN_DIRECTOR.id
      ? '搜索账号或模型…'
      : model
        ? '搜索 ' + (AGENT_NAMES[browsedProviderId] ?? browsedProviderId) + ' 模型…'
        : '切换本地通道…';
  const selectAndClose = (agent: AgentLike | null) => {
    props.onSelectChannel(agent);
    onClose();
  };

  return (
    <>
      <div
        className={popupStyles.backdrop}
        data-popup-backdrop=""
        aria-hidden="true"
        onPointerDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }}
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
      />
      <div
        ref={props.panelRef}
        id={props.popupId}
        role="dialog"
        aria-label="选择智能体与模型"
        popover="manual"
        className={s.popover}
        data-has-right={Boolean(thinking) || undefined}
      >
        <div className={s.body}>
          <ChannelRail
            browsingId={props.browsingId}
            autoLabel={props.autoLabel}
            otherPresets={props.otherPresets}
            onBrowse={props.onBrowse}
            onOpenCustom={props.onOpenCustom}
          />
          <div className={s.middle}>
            <div className={s.searchRow}>
              <Icon icon={Search01Icon} size={13} />
              <TextField
                className={s.searchInput}
                aria-label="搜索模型"
                placeholder={searchPlaceholder}
                value={query}
                onChange={(e) => props.onQueryChange(e.target.value)}
              />
              {browsedAgent && (
                <Button
                  iconOnly
                  className={s.refreshBtn}
                  data-spinning={props.refreshing || undefined}
                  disabled={props.refreshing}
                  aria-label="刷新模型缓存"
                  title="刷新该通道的模型缓存"
                  onClick={props.onRefresh}
                >
                  <Icon icon={RefreshIcon} size={12} />
                </Button>
              )}
            </div>
            <div className={s.list}>
              {model ? (
                <ModelOptionList
                  model={model}
                  filteredModels={props.filteredModels}
                  browsedIsCurrent={browsedIsCurrent}
                  browsedProviderId={browsedProviderId}
                  onSelectModel={(id, val) => props.onApplyOption(id, val, true)}
                />
              ) : browsedAgent && props.browsingId !== 'auto' ? (
                <EmptyChannelNotice
                  browsedAgent={browsedAgent}
                  browsedIsCurrent={browsedIsCurrent}
                  refreshing={props.refreshing}
                  connectionStatus={props.connectionStatus}
                  onSelectChannel={selectAndClose}
                />
              ) : (
                <ChannelFallbackList
                  current={props.current}
                  autoLabel={props.autoLabel}
                  visiblePresets={props.visiblePresets}
                  query={query}
                  connectionStatus={props.connectionStatus}
                  onSelectChannel={selectAndClose}
                />
              )}
            </div>
          </div>
          {thinking && (
            <ThinkingColumn
              thinking={thinking}
              modelOptionLabel={props.modelOptionLabel}
              onApplyOption={(id, val) => props.onApplyOption(id, val, false)}
            />
          )}
        </div>
        <ExtrasFooter
          extras={props.extras}
          extrasOpen={props.extrasOpen}
          onToggle={props.onToggleExtras}
          onApplyOption={(id, val) => props.onApplyOption(id, val, false)}
        />
      </div>
    </>
  );
}
