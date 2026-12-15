import { useEffect, useState } from 'react';
import {
  AGENT_PRESETS,
  BUILTIN_DIRECTOR,
  type BuiltinProviderCatalog,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import { Add01Icon, CheckmarkCircle02Icon } from '@hugeicons/core-free-icons';
import { Badge, Button, Disclosure, Icon, Switch, TextArea, TextField } from '../../shared/ui';
import { userError, type Send } from '../../shared/model';
import { customAgentRequest } from './AgentChannelSelect';
import { PERMISSION_OPTIONS, visiblePermissionMode } from './AgentPermissionPicker';
import { BuiltinDirectorSettings } from './BuiltinDirectorSettings';
import { ProviderGlyph } from './ProviderGlyph';
import s from './AgentPanel.module.css';
import a from './AgentSettings.module.css';

const AGENT_NAMES: Record<string, string> = {
  builtin: 'Linetest',
  codex: 'Codex',
  claude: 'Claude',
  gemini: 'Gemini',
  opencode: 'OpenCode',
  pi: 'Pi',
};

const CONNECTION_LABELS = {
  disconnected: '未连接',
  connecting: '连接中',
  ready: '已连接',
  failed: '连接失败',
} as const;

const CUSTOM_ID = '__custom__';

type AgentLike = NonNullable<WorkbenchSnapshot['preferredAgent']>;
type AvailabilityLike = WorkbenchSnapshot['agentAvailability'][number];

function sameAgent(aItem: AgentLike, bItem: AgentLike | null | undefined): boolean {
  return (
    Boolean(bItem) &&
    aItem.id === bItem?.id &&
    aItem.command === bItem.command &&
    aItem.args.length === bItem.args.length &&
    aItem.args.every((arg, i) => arg === bItem.args[i])
  );
}

function adapterSourceLabel(source: AvailabilityLike['adapterSource']): string {
  switch (source) {
    case 'bundled':
      return '内置适配';
    case 'managed':
      return '托管适配';
    case 'native':
      return '原生支持';
    default:
      return '已安装';
  }
}

function availabilityHint(item: AvailabilityLike | undefined, installed: boolean): string {
  if (!item) return installed ? '已安装' : '预设';
  if (item.id === 'builtin')
    return item.status === 'missing_key'
      ? '未配置模型 Key'
      : item.status === 'missing_bundle'
        ? '随包文件缺失'
        : '已就绪';
  if (item.preparing) return '正在准备适配器…';
  if (item.status === 'ready') return `已就绪 · ${adapterSourceLabel(item.adapterSource)}`;
  if (item.status === 'needs_adapter') return '已装 CLI · 待准备适配器';
  return `未检测到 ${item.cliCommand} CLI`;
}

function statusBadge(
  info: AvailabilityLike | undefined,
  installed: boolean,
): { label: string; tone: 'default' | 'accent' | 'warning' | 'danger' | 'success' } {
  if (!info)
    return installed ? { label: '已安装', tone: 'success' } : { label: '预设', tone: 'default' };
  if (info.status === 'ready') return { label: '已就绪', tone: 'success' };
  if (info.status === 'missing_key') return { label: '未配置 Key', tone: 'warning' };
  if (info.status === 'missing_bundle') return { label: '文件缺失', tone: 'danger' };
  if (info.status === 'needs_adapter') return { label: '待准备适配', tone: 'warning' };
  return { label: '未安装 CLI', tone: 'default' };
}

/** 面向 C 端创作者的 AI 导演设置：采用「左提供方列表 + 右详情配置」分栏，双主题一致。 */
export function AgentSettingsView({ snapshot, send }: { snapshot: WorkbenchSnapshot; send: Send }) {
  const [catalog, setCatalog] = useState<BuiltinProviderCatalog | null>();
  useEffect(() => {
    let active = true;
    const request = window.linetest.readBuiltinProviderCatalog?.() ?? Promise.resolve(null);
    void request.then(
      (value) => {
        if (active) setCatalog(value);
      },
      () => {
        if (active) setCatalog(null);
      },
    );
    return () => {
      active = false;
    };
  }, []);

  const [saving, setSaving] = useState(false);
  const { connection } = snapshot.session;
  const preferred = snapshot.preferredAgent;
  const detected = snapshot.detectedAgents ?? [];
  const availability = snapshot.agentAvailability ?? [];
  const availabilityById = new Map(availability.map((item) => [item.id, item]));
  const otherAvailability = availability.filter((item) => item.id !== BUILTIN_DIRECTOR.id);
  const otherAgents =
    otherAvailability.length > 0
      ? [
          ...otherAvailability.filter((item) => item.status === 'ready'),
          ...otherAvailability.filter((item) => item.status === 'needs_adapter'),
          ...otherAvailability.filter((item) => item.status === 'missing_cli'),
        ].map((item) => item.agent)
      : detected.length > 0
        ? detected.filter((agent) => agent.id !== BUILTIN_DIRECTOR.id)
        : AGENT_PRESETS;
  const builtinAgent = availabilityById.get(BUILTIN_DIRECTOR.id)?.agent ?? BUILTIN_DIRECTOR;
  const builtinInfo = availabilityById.get(BUILTIN_DIRECTOR.id);
  const builtinInstalled = detected.some((item) => item.id === BUILTIN_DIRECTOR.id);
  const builtinBadge = statusBadge(builtinInfo, builtinInstalled);
  const visibleAgents = [builtinAgent, ...otherAgents];
  const matchedPreset = visibleAgents.find((agent) => sameAgent(agent, preferred));
  const isCustom = Boolean(preferred && !matchedPreset);
  const firstDetected = detected[0];
  const activeAgentId = connection.status === 'ready' ? connection.agentId : firstDetected?.id;
  const builtinIsDefault =
    sameAgent(builtinAgent, preferred) ||
    (!preferred && (!activeAgentId || activeAgentId === BUILTIN_DIRECTOR.id));
  const usesExternalPreferred = Boolean(preferred && preferred.id !== BUILTIN_DIRECTOR.id);

  const [inspectedId, setInspectedId] = useState<string>(() =>
    isCustom
      ? CUSTOM_ID
      : matchedPreset && matchedPreset.id !== BUILTIN_DIRECTOR.id
        ? matchedPreset.id
        : (otherAgents[0]?.id ?? BUILTIN_DIRECTOR.id),
  );

  const activeName =
    connection.status === 'ready' && connection.agentId
      ? (AGENT_NAMES[connection.agentId] ?? connection.agentId)
      : undefined;

  const inspectedAgent =
    inspectedId === CUSTOM_ID
      ? undefined
      : (visibleAgents.find((agent) => agent.id === inspectedId) ?? builtinAgent);

  const savedProviderLabel = snapshot.builtinDirector
    ? (catalog?.providers.find((p) => p.id === snapshot.builtinDirector?.provider)?.name ??
      (snapshot.builtinDirector.provider === 'openai_compatible'
        ? '自定义接口'
        : snapshot.builtinDirector.provider))
    : undefined;

  async function selectAgent(next: AgentLike | null) {
    if (saving) return;
    setSaving(true);
    try {
      await send({
        type: 'set_preferred_agent',
        preferredAgent: next ? { id: next.id, command: next.command, args: [...next.args] } : null,
      });
    } finally {
      setSaving(false);
    }
  }

  async function prepareAdapter(agentId: string) {
    if (saving) return;
    setSaving(true);
    try {
      await send({ type: 'prepare_agent_adapter', agentId });
    } finally {
      setSaving(false);
    }
  }

  const inspectedInfo = inspectedAgent ? availabilityById.get(inspectedAgent.id) : undefined;
  const inspectedInstalled = inspectedAgent
    ? detected.some((item) => item.id === inspectedAgent.id)
    : false;
  const inspectedIsDefault = inspectedAgent ? sameAgent(inspectedAgent, preferred) : false;
  const inspectedBadge = statusBadge(inspectedInfo, inspectedInstalled);
  const externalPreparableAdapters = availability.filter(
    (item) =>
      item.status === 'needs_adapter' &&
      item.canPrepareAdapter &&
      item.id !== (inspectedId === CUSTOM_ID ? undefined : inspectedAgent?.id),
  );

  return (
    <div className={a.root}>
      <div className={a.topBar}>
        <div className={a.topTitleGroup}>
          <h3 className={a.topTitle}>Linetest 内置 AI 导演</h3>
        </div>
        <div className={a.topMeta}>
          <span className={s.statusPill} data-status={connection.status}>
            <i aria-hidden="true" />
            {activeName
              ? `${CONNECTION_LABELS[connection.status]} · ${activeName}`
              : CONNECTION_LABELS[connection.status]}
          </span>
        </div>
      </div>

      <section className={a.primaryCard} aria-label="Linetest 内置 AI 导演">
        <div className={a.detailHead}>
          <div className={a.detailTitle}>
            <ProviderGlyph id={BUILTIN_DIRECTOR.id} size={20} />
            <h3>Linetest</h3>
            <Badge tone={builtinBadge.tone}>{builtinBadge.label}</Badge>
          </div>
          <div className={a.detailHeadRight}>
            {builtinIsDefault ? (
              <Badge tone="accent">当前默认</Badge>
            ) : (
              <Button
                size="sm"
                variant="subtle"
                disabled={saving}
                onClick={() =>
                  void selectAgent({
                    id: builtinAgent.id,
                    command: builtinAgent.command,
                    args: [...builtinAgent.args],
                  })
                }
              >
                切回内置导演
              </Button>
            )}
          </div>
        </div>
        {catalog ? (
          <BuiltinDirectorSettings
            embedded
            saved={snapshot.builtinDirector}
            send={send}
            catalog={catalog}
          />
        ) : (
          <div className={a.detailRowStacked}>
            <div className={a.rowLabel}>
              <strong>模型目录</strong>
              <small>
                {catalog === undefined
                  ? '正在读取模型目录…'
                  : '模型目录缺失或损坏，请重新安装 Linetest。'}
              </small>
            </div>
          </div>
        )}
      </section>

      {connection.status === 'failed' && (
        <p className={s.settingsAlert} role="alert">
          {userError(connection.message, '导演连接失败，请重试。')}
        </p>
      )}

      <section className={a.collabCard} aria-label="协作方式">
        <div className={a.collabHead}>
          <strong>协作方式</strong>
          <small>决定 AI 导演提议的剪辑与画面修改如何生效</small>
        </div>
        <div className={s.permissionGrid} role="radiogroup" aria-label="默认协作方式">
          {PERMISSION_OPTIONS.map((opt) => {
            const active = visiblePermissionMode(snapshot.agentPermissionMode) === opt.mode;
            return (
              <button
                key={opt.mode}
                type="button"
                role="radio"
                aria-checked={active}
                className={s.permissionTile}
                onClick={() => {
                  if (snapshot.agentPermissionMode !== opt.mode) {
                    void send({ type: 'set_agent_permission_mode', mode: opt.mode });
                  }
                }}
              >
                <span className={s.permissionHead}>
                  <Icon icon={opt.icon} size={15} />
                  <strong>{opt.title}</strong>
                  {active && (
                    <span className={s.agentTileCheck} aria-hidden="true">
                      <Icon icon={CheckmarkCircle02Icon} size={15} />
                    </span>
                  )}
                </span>
                <small>{opt.description}</small>
              </button>
            );
          })}
        </div>
      </section>

      <div className={a.devWrap}>
        <Disclosure
          title="开发者选项：接入本机外部 AI 工具 (CLI / ACP)"
          defaultOpen={usesExternalPreferred}
        >
          <div className={a.devBody}>
            <div className={a.topBar}>
              <div className={a.topTitleGroup}>
                <small className={a.disclosureNote}>
                  如果你本机已经安装了 Codex、Claude、Gemini、Pi 或 OpenCode
                  等命令行助手，可在这里切换接入。
                </small>
              </div>
              <div className={a.topMeta}>
                <span className={a.autoToggle}>
                  <span>
                    <strong>自动选择</strong>
                    {!preferred && firstDetected
                      ? ` · ${AGENT_NAMES[firstDetected.id] ?? firstDetected.id}`
                      : ''}
                  </span>
                  <Switch
                    aria-label="自动选择 AI 助手"
                    checked={!preferred}
                    disabled={saving}
                    onChange={(checked) => {
                      if (checked) {
                        void selectAgent(null);
                      } else {
                        const target = inspectedAgent ?? builtinAgent;
                        void selectAgent({
                          id: target.id,
                          command: target.command,
                          args: [...target.args],
                        });
                      }
                    }}
                  />
                </span>
              </div>
            </div>

            <div className={a.splitCard} aria-label="AI 助手提供方配置">
              <div className={a.rail}>
                <div
                  className={a.railList}
                  role="tablist"
                  aria-label="提供方列表"
                  aria-orientation="vertical"
                >
                  {visibleAgents.map((agent) => {
                    const info = availabilityById.get(agent.id);
                    const installed = detected.some((item) => item.id === agent.id);
                    const isDefault = sameAgent(agent, preferred);
                    const isSelected = inspectedId !== CUSTOM_ID && inspectedAgent?.id === agent.id;
                    const name = AGENT_NAMES[agent.id] ?? agent.id;
                    const subtitle =
                      agent.id === BUILTIN_DIRECTOR.id && snapshot.builtinDirector?.apiKeyConfigured
                        ? `已就绪 · ${savedProviderLabel ?? snapshot.builtinDirector.provider}`
                        : availabilityHint(info, installed);
                    const tone =
                      info?.status === 'ready'
                        ? 'ready'
                        : info?.status === 'missing_key' || info?.status === 'needs_adapter'
                          ? 'warning'
                          : undefined;
                    return (
                      <div
                        key={agent.id}
                        className={a.railRow}
                        data-selected={isSelected}
                        data-status={info?.status}
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={isSelected}
                          className={a.railSelectBtn}
                          onClick={() => setInspectedId(agent.id)}
                        >
                          <span className={a.railIcon}>
                            <ProviderGlyph id={agent.id} size={18} />
                          </span>
                          <span className={a.railCopy}>
                            <span className={a.railNameLine}>
                              <span className={a.railName}>{name}</span>
                              {agent.id === BUILTIN_DIRECTOR.id &&
                                snapshot.builtinDirector?.model && (
                                  <span className={a.railMetaTag}>
                                    {snapshot.builtinDirector.model}
                                  </span>
                                )}
                            </span>
                            <span className={a.railSub} data-tone={tone}>
                              {subtitle}
                            </span>
                          </span>
                        </button>
                        <span className={a.railSwitch}>
                          <Switch
                            aria-label={`设为默认 AI 助手 · ${name}`}
                            checked={isDefault}
                            disabled={saving}
                            onChange={(checked) => {
                              setInspectedId(agent.id);
                              void selectAgent(
                                checked
                                  ? {
                                      id: agent.id,
                                      command: agent.command,
                                      args: [...agent.args],
                                    }
                                  : null,
                              );
                            }}
                          />
                        </span>
                      </div>
                    );
                  })}
                </div>

                <button
                  type="button"
                  className={a.railAddBtn}
                  data-selected={inspectedId === CUSTOM_ID}
                  onClick={() => setInspectedId(CUSTOM_ID)}
                >
                  <Icon icon={Add01Icon} size={15} />
                  <span>自定义启动命令</span>
                  {isCustom && (
                    <span className={a.railAddBadge}>
                      <Badge tone="accent">已启用</Badge>
                    </span>
                  )}
                </button>
              </div>

              <div className={a.detail} role="tabpanel">
                {inspectedId === CUSTOM_ID ? (
                  <>
                    <div className={a.detailHead}>
                      <div className={a.detailTitle}>
                        <ProviderGlyph id="custom" size={20} />
                        <h3>自定义启动命令</h3>
                        {isCustom && <Badge tone="accent">当前默认</Badge>}
                      </div>
                    </div>
                    <form
                      className={a.customForm}
                      onSubmit={async (event) => {
                        event.preventDefault();
                        if (saving) return;
                        const request = customAgentRequest(new FormData(event.currentTarget));
                        setSaving(true);
                        try {
                          await send(request);
                        } finally {
                          setSaving(false);
                        }
                      }}
                    >
                      <div className={a.detailRowStacked}>
                        <div className={a.rowLabel}>
                          <strong>高级选项</strong>
                          <small>
                            接入任意兼容 ACP 协议的本地可执行命令，保存后自动设为默认导演。
                          </small>
                        </div>
                      </div>
                      <div className={a.customFieldCol}>
                        <label>
                          名称标识
                          <TextField
                            name="id"
                            defaultValue={isCustom ? preferred?.id : ''}
                            placeholder="例如 my-agent"
                            required
                            pattern=".*\S.*"
                          />
                        </label>
                      </div>
                      <div className={a.customFieldCol}>
                        <label>
                          启动命令
                          <TextField
                            name="command"
                            defaultValue={isCustom ? preferred?.command : ''}
                            placeholder="例如 /usr/local/bin/my-acp-agent"
                            required
                            pattern=".*\S.*"
                          />
                        </label>
                      </div>
                      <div className={a.customFieldCol}>
                        <label>
                          启动参数（每行一个，可选）
                          <TextArea
                            name="args"
                            defaultValue={isCustom ? preferred?.args.join('\n') : ''}
                            placeholder="--acp"
                          />
                        </label>
                      </div>
                      <div className={a.actionFooter}>
                        <div className={a.actionPrimaryGroup}>
                          <Button type="submit" variant="primary" disabled={saving}>
                            保存并设为默认
                          </Button>
                          {isCustom && (
                            <Button
                              type="button"
                              variant="subtle"
                              disabled={saving}
                              onClick={() => void selectAgent(null)}
                            >
                              恢复自动选择
                            </Button>
                          )}
                        </div>
                      </div>
                    </form>
                  </>
                ) : inspectedAgent?.id === BUILTIN_DIRECTOR.id ? (
                  <div className={a.detailRowStacked}>
                    <div className={a.rowLabel}>
                      <strong>Linetest 内置导演</strong>
                      <small>
                        请在上方「Linetest 内置 AI 导演」主卡片中直接配置厂商、模型与密钥。
                      </small>
                    </div>
                  </div>
                ) : (
                  inspectedAgent && (
                    <>
                      <div className={a.detailHead}>
                        <div className={a.detailTitle}>
                          <ProviderGlyph id={inspectedAgent.id} size={20} />
                          <h3>{AGENT_NAMES[inspectedAgent.id] ?? inspectedAgent.id}</h3>
                          <Badge tone={inspectedBadge.tone}>{inspectedBadge.label}</Badge>
                        </div>
                        <div className={a.detailHeadRight}>
                          {inspectedIsDefault ? (
                            <Badge tone="accent">当前默认</Badge>
                          ) : (
                            <Button
                              size="sm"
                              variant="subtle"
                              disabled={saving}
                              onClick={() =>
                                void selectAgent({
                                  id: inspectedAgent.id,
                                  command: inspectedAgent.command,
                                  args: [...inspectedAgent.args],
                                })
                              }
                            >
                              设为默认
                            </Button>
                          )}
                        </div>
                      </div>

                      <div className={a.detailRows}>
                        <div className={a.detailRow}>
                          <div className={a.rowLabel}>
                            <strong>状态</strong>
                            <small>{availabilityHint(inspectedInfo, inspectedInstalled)}</small>
                          </div>
                          <div className={a.rowControl}>
                            <Badge tone={inspectedBadge.tone}>{inspectedBadge.label}</Badge>
                          </div>
                        </div>

                        <h4 className={a.detailSectionTitle}>运行环境</h4>

                        <div className={a.detailRow}>
                          <div className={a.rowLabel}>
                            <strong>本机 CLI 命令</strong>
                            <small>通过本机已登录的命令行直接拉起，复用现有账户</small>
                          </div>
                          <div className={a.rowControl}>
                            <code className={a.monoValue}>
                              {inspectedInfo?.cliCommand ?? inspectedAgent.command}
                            </code>
                          </div>
                        </div>

                        {inspectedInfo?.status === 'ready' && (
                          <div className={a.detailRow}>
                            <div className={a.rowLabel}>
                              <strong>协议适配</strong>
                              <small>用于与 Linetest 工作台工具桥接通信</small>
                            </div>
                            <div className={a.rowControl}>
                              <Badge tone="default">
                                {adapterSourceLabel(inspectedInfo.adapterSource)}
                              </Badge>
                            </div>
                          </div>
                        )}

                        {inspectedInfo?.status === 'needs_adapter' &&
                          inspectedInfo.canPrepareAdapter && (
                            <div className={a.detailRow}>
                              <div className={a.rowLabel}>
                                <strong>准备适配器</strong>
                                <small>
                                  {inspectedInfo.prepareError ??
                                    `在应用私有目录准备 ${AGENT_NAMES[inspectedAgent.id] ?? inspectedAgent.id} ACP 适配器，不修改全局环境。`}
                                </small>
                              </div>
                              <div className={a.rowControl}>
                                <Button
                                  size="sm"
                                  variant="primary"
                                  disabled={saving || inspectedInfo.preparing}
                                  onClick={() => void prepareAdapter(inspectedAgent.id)}
                                >
                                  {inspectedInfo.preparing
                                    ? '准备中…'
                                    : `准备 ${AGENT_NAMES[inspectedAgent.id] ?? inspectedAgent.id} 适配器`}
                                </Button>
                              </div>
                            </div>
                          )}

                        {inspectedInfo?.status === 'missing_cli' && (
                          <div className={a.detailRowStacked}>
                            <div className={a.rowLabel}>
                              <strong>未检测到本机 CLI</strong>
                              <small>
                                安装并登录 <code>{inspectedInfo.cliCommand}</code>{' '}
                                后重启或重新打开设置即可自动识别。
                              </small>
                            </div>
                          </div>
                        )}
                      </div>
                    </>
                  )
                )}
              </div>
            </div>

            {externalPreparableAdapters.length > 0 && (
              <div className={s.adapterPrepareList}>
                {externalPreparableAdapters.map((item) => {
                  const name = AGENT_NAMES[item.id] ?? item.id;
                  return (
                    <div key={item.id} className={s.adapterPrepareRow}>
                      <div className={s.adapterPrepareCopy}>
                        <strong>已检测到本机 {item.cliCommand} CLI</strong>
                        <small>
                          {item.prepareError ??
                            `点击在应用私有目录准备 ${name} ACP 适配器，不修改全局环境。`}
                        </small>
                      </div>
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={saving || item.preparing}
                        onClick={() => void prepareAdapter(item.id)}
                      >
                        {item.preparing ? '准备中…' : `准备 ${name} 适配器`}
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Disclosure>
      </div>
    </div>
  );
}
