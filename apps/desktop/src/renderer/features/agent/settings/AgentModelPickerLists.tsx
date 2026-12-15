import { AccountModelOptions } from './builtin/AccountModelOptions';
import { ArrowDown01Icon, ArrowUp01Icon, Tick02Icon } from '@hugeicons/core-free-icons';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { Button, Icon, Select, Switch } from '../../../shared/ui';
import {
  AGENT_LONG_LABELS,
  effortLabel,
  isBooleanConfig,
  type AgentLike,
  type SessionConfig,
} from './agent-settings-helpers';
import { ProviderGlyph } from './ProviderGlyph';
import s from './AgentModelPicker.module.css';

function ChannelRowButton({
  glyphId,
  label,
  selected,
  shortcut,
  onClick,
}: {
  glyphId: string;
  label: string;
  selected: boolean;
  shortcut?: string | undefined;
  onClick: () => void;
}) {
  return (
    <Button className={s.rowItem} data-selected={selected || undefined} onClick={onClick}>
      <span className={s.rowGlyph}>
        <ProviderGlyph id={glyphId} size={14} />
      </span>
      <span className={s.rowLabel}>{label}</span>
      {selected && (
        <span className={s.check}>
          <Icon icon={Tick02Icon} size={13} />
        </span>
      )}
      {shortcut && <kbd className={s.indexKey}>{shortcut}</kbd>}
    </Button>
  );
}

export function ModelOptionList({
  model,
  filteredModels,
  browsedIsCurrent,
  browsedProviderId,
  onSelectModel,
}: {
  model: SessionConfig;
  filteredModels: readonly SessionConfig['options'][number][];
  browsedIsCurrent: boolean;
  browsedProviderId: string;
  onSelectModel: (modelId: string, optionId: string) => void;
}) {
  if (filteredModels.length === 0) return <p className={s.emptyNote}>没有匹配的模型</p>;
  if (browsedProviderId === 'builtin')
    return (
      <AccountModelOptions
        options={filteredModels}
        selected={browsedIsCurrent ? model.value : ''}
        onSelect={(value) => onSelectModel(model.id, value)}
      />
    );
  return filteredModels.map((opt, idx) => (
    <ChannelRowButton
      key={opt.id}
      glyphId={browsedProviderId}
      label={opt.label}
      selected={browsedIsCurrent && opt.id === model.value}
      shortcut={idx < 9 ? `⌘${idx + 1}` : undefined}
      onClick={() => onSelectModel(model.id, opt.id)}
    />
  ));
}

export function ChannelFallbackList({
  current,
  autoLabel,
  visiblePresets,
  query,
  connectionStatus,
  onSelectChannel,
}: {
  current: string;
  autoLabel: string;
  visiblePresets: readonly AgentLike[];
  query: string;
  connectionStatus: WorkbenchSnapshot['session']['connection']['status'] | undefined;
  onSelectChannel: (agent: AgentLike | null) => void;
}) {
  const needle = query.trim().toLowerCase();
  const matched = visiblePresets.filter(
    (agent) =>
      !needle ||
      agent.id.toLowerCase().includes(needle) ||
      (AGENT_LONG_LABELS[agent.id] ?? '').toLowerCase().includes(needle),
  );

  return (
    <>
      <ChannelRowButton
        glyphId="auto"
        label={autoLabel}
        selected={current === 'auto'}
        onClick={() => onSelectChannel(null)}
      />
      {matched.map((agent) => (
        <ChannelRowButton
          key={agent.id}
          glyphId={agent.id}
          label={AGENT_LONG_LABELS[agent.id] ?? agent.id}
          selected={current === agent.id}
          onClick={() => onSelectChannel(agent)}
        />
      ))}
      <p className={s.hintNote}>
        {connectionStatus === 'connecting'
          ? '正在后台连接并缓存模型列表…'
          : '点击左侧图标可直接浏览对应通道缓存的模型。'}
      </p>
    </>
  );
}

export function ThinkingColumn({
  thinking,
  modelOptionLabel,
  onApplyOption,
}: {
  thinking: SessionConfig;
  modelOptionLabel: string | undefined;
  onApplyOption: (id: string, value: string) => void;
}) {
  return (
    <div className={s.right}>
      <div className={s.rightHead}>
        <span>思考深度</span>
        {modelOptionLabel && <small>{modelOptionLabel}</small>}
      </div>
      <div className={s.effortList}>
        {thinking.options.map((opt) => {
          const selected = opt.id === thinking.value;
          return (
            <Button
              key={opt.id}
              className={s.rowItem}
              data-selected={selected || undefined}
              onClick={() => onApplyOption(thinking.id, opt.id)}
            >
              <span className={s.rowLabel}>{effortLabel(opt.label)}</span>
              {selected && (
                <span className={s.check}>
                  <Icon icon={Tick02Icon} size={13} />
                </span>
              )}
            </Button>
          );
        })}
      </div>
    </div>
  );
}

export function ExtrasFooter({
  extras,
  extrasOpen,
  onToggle,
  onApplyOption,
}: {
  extras: readonly SessionConfig[];
  extrasOpen: boolean;
  onToggle: () => void;
  onApplyOption: (id: string, value: string) => void;
}) {
  if (extras.length === 0) return null;
  const preview = extras
    .map((c) => c.options.find((o) => o.id === c.value)?.label ?? c.value)
    .slice(0, 2)
    .join(' · ');

  return (
    <div className={s.footer}>
      <Button size="xs" className={s.footerToggle} aria-expanded={extrasOpen} onClick={onToggle}>
        <span>
          {preview}
          {extras.length > 2 ? ' · +' + (extras.length - 2) : ''}
        </span>
        <Icon icon={extrasOpen ? ArrowDown01Icon : ArrowUp01Icon} size={12} />
      </Button>
      {extrasOpen && (
        <div className={s.extrasList}>
          {extras.map((cfg) => (
            <div key={cfg.id} className={s.extraRow}>
              <span className={s.extraLabel}>{cfg.label}</span>
              {isBooleanConfig(cfg) ? (
                <Switch
                  aria-label={cfg.label}
                  checked={cfg.value === 'true'}
                  onChange={(checked) => onApplyOption(cfg.id, checked ? 'true' : 'false')}
                />
              ) : (
                <Select
                  aria-label={cfg.label}
                  value={cfg.value}
                  options={cfg.options.map((o) => ({ value: o.id, label: o.label }))}
                  onChange={(value) => onApplyOption(cfg.id, value)}
                />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function EmptyChannelNotice({
  browsedAgent,
  browsedIsCurrent,
  refreshing,
  connectionStatus,
  onSelectChannel,
}: {
  browsedAgent: AgentLike;
  browsedIsCurrent: boolean;
  refreshing: boolean;
  connectionStatus: WorkbenchSnapshot['session']['connection']['status'] | undefined;
  onSelectChannel: (agent: AgentLike) => void;
}) {
  const label = AGENT_LONG_LABELS[browsedAgent.id] ?? browsedAgent.id;
  const probing = refreshing || (browsedIsCurrent && connectionStatus === 'connecting');
  return (
    <div className={s.emptyChannel}>
      <ChannelRowButton
        glyphId={browsedAgent.id}
        label={browsedIsCurrent ? '当前通道 · ' + label : '切换为 ' + label}
        selected={browsedIsCurrent}
        onClick={() => onSelectChannel(browsedAgent)}
      />
      <p className={s.hintNote}>
        {probing
          ? '正在后台探测该通道的模型列表并写入本地缓存…'
          : '暂无该通道的模型缓存，点击右上角刷新或直接切换即可拉取并缓存。'}
      </p>
    </div>
  );
}
