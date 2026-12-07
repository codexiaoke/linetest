import { useEffect, useId, useMemo, useState } from 'react';
import { AGENT_PRESETS, type WorkbenchSnapshot } from '@linetest/contracts';
import {
  ArrowDown01Icon,
  ArrowUp01Icon,
  PlusSignIcon,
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
  codex: 'Codex ACP (codex-acp)',
  pi: 'Pi ACP (pi-acp)',
  claude: 'Claude ACP',
  opencode: 'OpenCode ACP',
  gemini: 'Gemini ACP',
};

const SHORT_LABELS: Record<string, string> = {
  codex: 'Codex',
  pi: 'Pi',
  claude: 'Claude',
  opencode: 'OpenCode',
  gemini: 'Gemini',
};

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

/** 参考 T3 Code 的统一模型/思考深度选择器：输入栏仅留单胶囊，点击展开三栏浮层。 */
export function AgentModelPicker({
  preferred,
  detected = [],
  activeAgentId,
  connectionStatus,
  configOptions,
  send,
}: {
  preferred: WorkbenchSnapshot['preferredAgent'];
  detected?: WorkbenchSnapshot['detectedAgents'];
  activeAgentId?: string | undefined;
  connectionStatus?: WorkbenchSnapshot['session']['connection']['status'] | undefined;
  configOptions: readonly SessionConfig[];
  send: Send;
}) {
  const { open, setOpen, trigger, panel } = usePopup();
  const [query, setQuery] = useState('');
  const [extrasOpen, setExtrasOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const popupId = useId();

  const visiblePresets = detected.length > 0 ? detected : AGENT_PRESETS;
  const matchedPreset = visiblePresets.find((agent) => sameAgent(agent, preferred));
  const current = matchedPreset?.id ?? (preferred ? 'current' : 'auto');
  const effectiveProviderId =
    activeAgentId ?? matchedPreset?.id ?? detected[0]?.id ?? preferred?.id ?? 'auto';

  const { model, thinking, extras } = useMemo(
    () => partitionSessionConfigs(configOptions),
    [configOptions],
  );

  const modelOptionLabel = model?.options.find((o) => o.id === model.value)?.label;
  const thinkingOptionLabel = thinking?.options.find((o) => o.id === thinking.value)?.label;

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

  // 浮层打开时支持 ⌘1–⌘9 快捷切换列表中的模型，与提示徽标一致。
  useEffect(() => {
    if (!open || !model || filteredModels.length === 0) return;
    const activeModel = model;
    function onKeyDown(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (!/^[1-9]$/.test(e.key)) return;
      const target = filteredModels[Number(e.key) - 1];
      if (!target) return;
      e.preventDefault();
      e.stopPropagation();
      void send({ type: 'set_session_config', id: activeModel.id, value: target.id });
      setOpen(false);
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, model, filteredModels, send, setOpen]);

  async function selectChannel(agent: AgentLike | null) {
    if (saving) return;
    setSaving(true);
    try {
      await send({
        type: 'set_preferred_agent',
        preferredAgent: agent
          ? { id: agent.id, command: agent.command, args: [...agent.args] }
          : null,
      });
    } finally {
      setSaving(false);
    }
  }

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
          modelOptionLabel
            ? (SHORT_LABELS[effectiveProviderId] ?? effectiveProviderId) +
              ' · ' +
              modelOptionLabel +
              (thinkingOptionLabel ? ' · ' + thinkingOptionLabel : '')
            : channelFallbackLabel
        }
        onClick={() => {
          setQuery('');
          setOpen(!open);
        }}
      >
        <span className={s.triggerGlyph}>
          <ProviderGlyph id={effectiveProviderId} size={14} />
        </span>
        {modelOptionLabel ? (
          <>
            <span className={s.triggerModel}>{modelOptionLabel}</span>
            {thinkingOptionLabel && <span className={s.triggerEffort}>{thinkingOptionLabel}</span>}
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
                  data-active={current === 'auto' || undefined}
                  aria-label={autoLabel}
                  title={autoLabel}
                  onClick={() => void selectChannel(null)}
                >
                  <ProviderGlyph id="auto" size={16} />
                </Button>
                {visiblePresets.map((agent) => {
                  const active = current === agent.id;
                  const title = LABELS[agent.id] ?? agent.id;
                  return (
                    <Button
                      key={agent.id}
                      iconOnly
                      className={s.railBtn}
                      data-active={active || undefined}
                      aria-label={title}
                      title={title}
                      onClick={() => void selectChannel(agent)}
                    >
                      <ProviderGlyph id={agent.id} size={16} />
                    </Button>
                  );
                })}
                <div className={s.railSpacer} />
                <Button
                  iconOnly
                  className={s.railBtn}
                  data-active={current === 'current' || undefined}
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
                    placeholder={model ? '搜索模型…' : '切换本地通道…'}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </div>

                <div className={s.list}>
                  {model ? (
                    filteredModels.length > 0 ? (
                      filteredModels.map((opt, idx) => {
                        const selected = opt.id === model.value;
                        return (
                          <Button
                            key={opt.id}
                            className={s.rowItem}
                            data-selected={selected || undefined}
                            onClick={() => {
                              void send({
                                type: 'set_session_config',
                                id: model.id,
                                value: opt.id,
                              });
                              setOpen(false);
                            }}
                          >
                            <span className={s.rowGlyph}>
                              <ProviderGlyph id={effectiveProviderId} size={14} />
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
                          ? '正在后台连接并加载该通道的模型列表…'
                          : connectionStatus === 'ready'
                            ? '当前通道未提供可选模型列表。'
                            : '打开作品后会自动连接并缓存各通道的模型列表。'}
                      </p>
                    </>
                  )}
                </div>
              </div>

              {thinking && (
                <div className={s.right}>
                  <div className={s.rightHead}>
                    <span>Thinking Level</span>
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
                          onClick={() => {
                            void send({
                              type: 'set_session_config',
                              id: thinking.id,
                              value: opt.id,
                            });
                          }}
                        >
                          <span className={s.rowLabel}>{opt.label}</span>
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
                              void send({
                                type: 'set_session_config',
                                id: cfg.id,
                                value: checked ? 'true' : 'false',
                              })
                            }
                          />
                        ) : (
                          <Select
                            aria-label={cfg.label}
                            value={cfg.value}
                            options={cfg.options.map((o) => ({ value: o.id, label: o.label }))}
                            onChange={(value) =>
                              void send({ type: 'set_session_config', id: cfg.id, value })
                            }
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
