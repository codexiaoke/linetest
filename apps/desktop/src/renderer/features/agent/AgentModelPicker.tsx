import { useEffect, useId, useMemo, useState } from 'react';
import {
  AGENT_PRESETS,
  BUILTIN_DIRECTOR,
  agentCacheKey,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import {
  ArrowDown01Icon,
  ArrowUp01Icon,
  PlusSignIcon,
  RefreshIcon,
  Search01Icon,
  Tick02Icon,
} from '@hugeicons/core-free-icons';
import {
  Button,
  Dialog,
  FieldLabel,
  Icon,
  Select,
  Switch,
  TextArea,
  TextField,
} from '../../shared/ui';
import { usePopup } from '../../shared/ui/usePopup';
import popupStyles from '../../shared/ui/Popup.module.css';
import type { Send } from '../../shared/model';
import { primitives as formStyles } from '../../shared/styles';
import { customAgentRequest } from './AgentChannelSelect';
import { ProviderGlyph } from './ProviderGlyph';
import s from './AgentModelPicker.module.css';

type AgentLike = NonNullable<WorkbenchSnapshot['preferredAgent']>;
type SessionConfig = WorkbenchSnapshot['session']['configOptions'][number];

const LABELS: Record<string, string> = {
  builtin: 'Linetest',
  codex: 'Codex ACP (codex-acp)',
  pi: 'Pi ACP (pi-acp)',
  claude: 'Claude ACP',
  opencode: 'OpenCode ACP',
  gemini: 'Gemini ACP',
};

const SHORT_LABELS: Record<string, string> = {
  builtin: 'Linetest',
  codex: 'Codex',
  pi: 'Pi',
  claude: 'Claude',
  opencode: 'OpenCode',
  gemini: 'Gemini',
};

const EFFORT_LABELS = new Map([
  ['minimal', '最低'],
  ['low', '低'],
  ['medium', '中'],
  ['high', '高'],
  ['xhigh', '极高'],
  ['off', '关闭'],
  ['none', '关闭'],
]);
function effortLabel(label: string) {
  return EFFORT_LABELS.get(label.toLowerCase()) ?? label;
}

function sameAgent(a: AgentLike, b: AgentLike | null | undefined): boolean {
  return (
    Boolean(b) &&
    a.id === b?.id &&
    a.command === b.command &&
    a.args.length === b.args.length &&
    a.args.every((arg, i) => arg === b.args[i])
  );
}

/** 将会话下发的平铺配置归类为模型、思考深度与折叠的高级选项。 */
export function partitionSessionConfigs(configs: readonly SessionConfig[]) {
  let model: SessionConfig | undefined;
  let thinking: SessionConfig | undefined;
  const extras: SessionConfig[] = [];
  for (const item of configs) {
    const key = (item.id + ' ' + item.label).toLowerCase();
    if (!model && /(model|模型)/.test(key)) {
      model = item;
    } else if (!thinking && /(reason|think|effort|思考|推理)/.test(key)) {
      thinking = item;
    } else {
      extras.push(item);
    }
  }
  return { model, thinking, extras };
}

function isBooleanConfig(config: SessionConfig): boolean {
  return (
    config.options.length === 2 &&
    config.options.some((o) => o.id === 'true') &&
    config.options.some((o) => o.id === 'false')
  );
}

function toMutableAgent(agent: AgentLike) {
  return { id: agent.id, command: agent.command, args: [...agent.args] };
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
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const popupId = useId();

  const otherPresets = useMemo(
    () => (detected.length ? detected : AGENT_PRESETS).filter((a) => a.id !== BUILTIN_DIRECTOR.id),
    [detected],
  );
  const visiblePresets = useMemo(() => [BUILTIN_DIRECTOR, ...otherPresets], [otherPresets]);
  const matchedPreset = visiblePresets.find((agent) => sameAgent(agent, preferred));
  const current = matchedPreset?.id ?? (preferred ? 'current' : 'auto');
  const effectiveAgent = preferred ?? detected[0] ?? null;
  const effectiveProviderId = activeAgentId ?? effectiveAgent?.id ?? 'auto';

  // 触发胶囊：优先显示活跃会话配置，未完成握手前直接读取当前通道的本地缓存，保证 0ms 秒显。
  const triggerConfigs = useMemo(() => {
    if (configOptions.length > 0) return configOptions;
    if (!effectiveAgent) return [];
    return agentConfigs[agentCacheKey(effectiveAgent)] ?? [];
  }, [configOptions, effectiveAgent, agentConfigs]);

  const { model: activeModel, thinking: activeThinking } = useMemo(
    () => partitionSessionConfigs(triggerConfigs),
    [triggerConfigs],
  );
  const activeModelLabel = activeModel?.options.find((o) => o.id === activeModel.value)?.label;
  // 长型号把最后四个字单独保留，避免不同版本被截成相同的前缀。
  const modelChars = Array.from(activeModelLabel ?? '');
  const activeThinkingLabel = activeThinking?.options.find(
    (o) => o.id === activeThinking.value,
  )?.label;

  // 当前在浮层左侧栏中正在浏览的目标通道。
  const browsedAgent: AgentLike | null = useMemo(() => {
    if (browsingId === 'auto') return effectiveAgent;
    if (browsingId === 'current') return preferred;
    return visiblePresets.find((a) => a.id === browsingId) ?? effectiveAgent;
  }, [browsingId, effectiveAgent, preferred, visiblePresets]);

  const browsedIsCurrent =
    browsingId === current ||
    (browsingId === 'auto' && current === 'auto') ||
    Boolean(browsedAgent && effectiveAgent && sameAgent(browsedAgent, effectiveAgent));

  const browsedProviderId = browsedAgent?.id ?? effectiveProviderId;
  const browsedConfigs = useMemo(() => {
    if (browsedIsCurrent && configOptions.length > 0) return configOptions;
    if (!browsedAgent) return [];
    return agentConfigs[agentCacheKey(browsedAgent)] ?? [];
  }, [browsedIsCurrent, configOptions, browsedAgent, agentConfigs]);

  const { model, thinking, extras } = useMemo(
    () => partitionSessionConfigs(browsedConfigs),
    [browsedConfigs],
  );
  const modelOptionLabel = model?.options.find((o) => o.id === model.value)?.label;

  const firstDetected = detected[0];
  const autoLabel = firstDetected
    ? '自动探测 · ' + (SHORT_LABELS[firstDetected.id] ?? firstDetected.id)
    : '自动探测';
  const channelFallbackLabel =
    current === 'auto'
      ? autoLabel
      : current === 'current'
        ? (preferred?.id ?? '自定义') + '（自定义）'
        : (LABELS[current] ?? current);

  const filteredModels = useMemo(() => {
    if (!model) return [];
    const q = query.trim().toLowerCase();
    if (!q) return model.options;
    return model.options.filter(
      (opt) => opt.label.toLowerCase().includes(q) || opt.id.toLowerCase().includes(q),
    );
  }, [model, query]);

  async function selectChannel(agent: AgentLike | null) {
    if (saving) return;
    setSaving(true);
    try {
      await send({
        type: 'set_preferred_agent',
        preferredAgent: agent ? toMutableAgent(agent) : null,
      });
    } finally {
      setSaving(false);
    }
  }

  async function applyOption(id: string, value: string, closeAfter = false) {
    if (saving) return;
    const target = !browsedIsCurrent && browsedAgent ? toMutableAgent(browsedAgent) : undefined;
    setSaving(true);
    try {
      await send({
        type: 'set_session_config',
        id,
        value,
        ...(target ? { agent: target } : {}),
      });
      if (closeAfter) setOpen(false);
    } finally {
      setSaving(false);
    }
  }

  async function refreshBrowsed() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await send({
        type: 'refresh_agent_catalog',
        ...(browsedAgent ? { agent: toMutableAgent(browsedAgent) } : {}),
      });
    } finally {
      setRefreshing(false);
    }
  }

  // 浮层打开时支持 ⌘1–⌘9 快捷切换当前浏览列表中的模型，与提示徽标一致。
  useEffect(() => {
    if (!open || !model || filteredModels.length === 0) return;
    const modelId = model.id;
    const target = !browsedIsCurrent && browsedAgent ? toMutableAgent(browsedAgent) : undefined;
    function onKeyDown(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (!/^[1-9]$/.test(e.key)) return;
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
      setOpen(false);
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, model, filteredModels, browsedIsCurrent, browsedAgent, send, setOpen]);

  return (
    <>
      <Button
        ref={trigger}
        className={s.trigger}
        role="combobox"
        aria-label="智能体通道"
        aria-expanded={open}
        aria-controls={open ? popupId : undefined}
        data-value={current}
        disabled={saving}
        title={
          activeModelLabel
            ? (SHORT_LABELS[effectiveProviderId] ?? effectiveProviderId) +
              ' · ' +
              activeModelLabel +
              (activeThinkingLabel ? ' · ' + effortLabel(activeThinkingLabel) : '')
            : channelFallbackLabel
        }
        onClick={() => {
          if (!open) {
            setQuery('');
            setBrowsingId(current);
          }
          setOpen(!open);
        }}
      >
        <span className={s.triggerGlyph}>
          <ProviderGlyph id={effectiveProviderId} size={14} />
        </span>
        {activeModelLabel ? (
          <>
            <span className={s.triggerModel}>
              {modelChars.length > 10 ? (
                <>
                  <span>{modelChars.slice(0, -4).join('')}</span>
                  {modelChars.slice(-4).join('')}
                </>
              ) : (
                activeModelLabel
              )}
            </span>
            {activeThinkingLabel && (
              <span className={s.triggerEffort}>{effortLabel(activeThinkingLabel)}</span>
            )}
          </>
        ) : (
          <span className={s.triggerModel}>{channelFallbackLabel}</span>
        )}
        <Icon icon={ArrowDown01Icon} size={12} />
      </Button>

      {open && (
        <>
          <div
            className={popupStyles.backdrop}
            data-popup-backdrop=""
            aria-hidden="true"
            onPointerDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
            }}
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
            }}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
          />
          <div
            ref={panel}
            id={popupId}
            role="dialog"
            aria-label="选择智能体与模型"
            popover="manual"
            className={s.popover}
            data-has-right={Boolean(thinking) || undefined}
          >
            <div className={s.body}>
              <div className={s.rail} role="tablist" aria-label="本地通道">
                <Button
                  iconOnly
                  className={s.railBtn}
                  data-active={browsingId === BUILTIN_DIRECTOR.id || undefined}
                  aria-label={LABELS[BUILTIN_DIRECTOR.id] ?? BUILTIN_DIRECTOR.id}
                  title={LABELS[BUILTIN_DIRECTOR.id] ?? BUILTIN_DIRECTOR.id}
                  onClick={() => {
                    setBrowsingId(BUILTIN_DIRECTOR.id);
                    setQuery('');
                  }}
                >
                  <ProviderGlyph id={BUILTIN_DIRECTOR.id} size={16} />
                </Button>
                <Button
                  iconOnly
                  className={s.railBtn}
                  data-active={browsingId === 'auto' || undefined}
                  aria-label={autoLabel}
                  title={autoLabel}
                  onClick={() => {
                    setBrowsingId('auto');
                    setQuery('');
                  }}
                >
                  <ProviderGlyph id="auto" size={16} />
                </Button>
                {otherPresets.map((agent) => {
                  const active = browsingId === agent.id;
                  const title = LABELS[agent.id] ?? agent.id;
                  return (
                    <Button
                      key={agent.id}
                      iconOnly
                      className={s.railBtn}
                      data-active={active || undefined}
                      aria-label={title}
                      title={title}
                      onClick={() => {
                        setBrowsingId(agent.id);
                        setQuery('');
                      }}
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
                  onClick={() => {
                    setOpen(false);
                    setEditing(true);
                  }}
                >
                  <Icon icon={PlusSignIcon} size={15} />
                </Button>
              </div>

              <div className={s.middle}>
                <div className={s.searchRow}>
                  <Icon icon={Search01Icon} size={13} />
                  <TextField
                    className={s.searchInput}
                    aria-label="搜索模型"
                    placeholder={
                      model
                        ? '搜索 ' +
                          (SHORT_LABELS[browsedProviderId] ?? browsedProviderId) +
                          ' 模型…'
                        : '切换本地通道…'
                    }
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                  {browsedAgent && (
                    <Button
                      iconOnly
                      className={s.refreshBtn}
                      data-spinning={refreshing || undefined}
                      disabled={refreshing}
                      aria-label="刷新模型缓存"
                      title="刷新该通道的模型缓存"
                      onClick={() => void refreshBrowsed()}
                    >
                      <Icon icon={RefreshIcon} size={12} />
                    </Button>
                  )}
                </div>

                <div className={s.list}>
                  {model ? (
                    filteredModels.length > 0 ? (
                      filteredModels.map((opt, idx) => {
                        const selected = browsedIsCurrent && opt.id === model.value;
                        return (
                          <Button
                            key={opt.id}
                            className={s.rowItem}
                            data-selected={selected || undefined}
                            onClick={() => void applyOption(model.id, opt.id, true)}
                          >
                            <span className={s.rowGlyph}>
                              <ProviderGlyph id={browsedProviderId} size={14} />
                            </span>
                            <span className={s.rowLabel}>{opt.label}</span>
                            {selected && (
                              <span className={s.check}>
                                <Icon icon={Tick02Icon} size={13} />
                              </span>
                            )}
                            {idx < 9 && <kbd className={s.indexKey}>⌘{idx + 1}</kbd>}
                          </Button>
                        );
                      })
                    ) : (
                      <p className={s.emptyNote}>没有匹配的模型</p>
                    )
                  ) : browsedAgent && browsingId !== 'auto' ? (
                    <div className={s.emptyChannel}>
                      <Button
                        className={s.rowItem}
                        data-selected={browsedIsCurrent || undefined}
                        onClick={() => {
                          void selectChannel(browsedAgent);
                          setOpen(false);
                        }}
                      >
                        <span className={s.rowGlyph}>
                          <ProviderGlyph id={browsedAgent.id} size={14} />
                        </span>
                        <span className={s.rowLabel}>
                          {browsedIsCurrent
                            ? '当前通道 · ' + (LABELS[browsedAgent.id] ?? browsedAgent.id)
                            : '切换为 ' + (LABELS[browsedAgent.id] ?? browsedAgent.id)}
                        </span>
                        {browsedIsCurrent && (
                          <span className={s.check}>
                            <Icon icon={Tick02Icon} size={13} />
                          </span>
                        )}
                      </Button>
                      <p className={s.hintNote}>
                        {refreshing || (browsedIsCurrent && connectionStatus === 'connecting')
                          ? '正在后台探测该通道的模型列表并写入本地缓存…'
                          : '暂无该通道的模型缓存，点击右上角刷新或直接切换即可拉取并缓存。'}
                      </p>
                    </div>
                  ) : (
                    <>
                      <Button
                        className={s.rowItem}
                        data-selected={current === 'auto' || undefined}
                        onClick={() => {
                          void selectChannel(null);
                          setOpen(false);
                        }}
                      >
                        <span className={s.rowGlyph}>
                          <ProviderGlyph id="auto" size={14} />
                        </span>
                        <span className={s.rowLabel}>{autoLabel}</span>
                        {current === 'auto' && (
                          <span className={s.check}>
                            <Icon icon={Tick02Icon} size={13} />
                          </span>
                        )}
                      </Button>
                      {visiblePresets
                        .filter((a) => {
                          const q = query.trim().toLowerCase();
                          if (!q) return true;
                          return (
                            a.id.toLowerCase().includes(q) ||
                            (LABELS[a.id] ?? '').toLowerCase().includes(q)
                          );
                        })
                        .map((agent) => {
                          const selected = current === agent.id;
                          return (
                            <Button
                              key={agent.id}
                              className={s.rowItem}
                              data-selected={selected || undefined}
                              onClick={() => {
                                void selectChannel(agent);
                                setOpen(false);
                              }}
                            >
                              <span className={s.rowGlyph}>
                                <ProviderGlyph id={agent.id} size={14} />
                              </span>
                              <span className={s.rowLabel}>{LABELS[agent.id] ?? agent.id}</span>
                              {selected && (
                                <span className={s.check}>
                                  <Icon icon={Tick02Icon} size={13} />
                                </span>
                              )}
                            </Button>
                          );
                        })}
                      <p className={s.hintNote}>
                        {connectionStatus === 'connecting'
                          ? '正在后台连接并缓存模型列表…'
                          : '点击左侧图标可直接浏览对应通道缓存的模型。'}
                      </p>
                    </>
                  )}
                </div>
              </div>

              {thinking && (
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
                          onClick={() => void applyOption(thinking.id, opt.id)}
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
              )}
            </div>

            {extras.length > 0 && (
              <div className={s.footer}>
                <Button
                  size="xs"
                  className={s.footerToggle}
                  aria-expanded={extrasOpen}
                  onClick={() => setExtrasOpen((v) => !v)}
                >
                  <span>
                    {extras
                      .map((c) => c.options.find((o) => o.id === c.value)?.label ?? c.value)
                      .slice(0, 2)
                      .join(' · ')}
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
                            onChange={(checked) =>
                              void applyOption(cfg.id, checked ? 'true' : 'false')
                            }
                          />
                        ) : (
                          <Select
                            aria-label={cfg.label}
                            value={cfg.value}
                            options={cfg.options.map((o) => ({ value: o.id, label: o.label }))}
                            onChange={(value) => void applyOption(cfg.id, value)}
                          />
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {editing && (
        <Dialog title="自定义智能体命令" close={() => setEditing(false)}>
          <form
            className={formStyles.form}
            onSubmit={async (event) => {
              event.preventDefault();
              if (saving) return;
              const request = customAgentRequest(new FormData(event.currentTarget));
              setSaving(true);
              try {
                if (await send(request)) setEditing(false);
              } finally {
                setSaving(false);
              }
            }}
          >
            <FieldLabel>
              智能体标识
              <TextField name="id" defaultValue={preferred?.id} required pattern=".*\S.*" />
            </FieldLabel>
            <FieldLabel>
              启动命令
              <TextField
                name="command"
                defaultValue={preferred?.command}
                required
                pattern=".*\S.*"
              />
            </FieldLabel>
            <FieldLabel>
              启动参数（每行一个）
              <TextArea name="args" defaultValue={preferred?.args.join('\n')} />
            </FieldLabel>
            <Button type="submit" variant="primary" disabled={saving}>
              保存
            </Button>
          </form>
        </Dialog>
      )}
    </>
  );
}
